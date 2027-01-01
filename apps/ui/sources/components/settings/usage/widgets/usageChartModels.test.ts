import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { describe, expect, it } from 'vitest';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import {
  projectUsageAgentShares,
  projectUsageConstellationModel,
  projectUsageDaylight,
  projectUsageDayModel,
  projectUsageFlowModel,
  projectUsagePortraitModel,
  projectUsageRecordFacts,
  projectUsageScoreModel,
  projectUsageRiverModel,
  projectUsageRunLengthModel,
  projectUsageSkyModel,
  projectUsageSteeringModel,
  resolveUsageChartDay,
  usageSteeringRecorded,
  usageRiverHasShape,
  projectUsageWeekHours,
  type UsageAgentCalendar,
} from './usageChartModels';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { normalizeUsageQuery, resolveUsageQueryPeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { projectUsagePlanetFamilyModels } from './usageChartModels';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const START = Date.UTC(2026, 8, 7); // Monday 7 Sep 2026, UTC calendar
describe('Usage flow running bucket', () => {
  it.each([
    { period: '7days', granularity: 'day', count: 7, step: DAY, timeUnitMs: 1 },
    { period: '30days', granularity: 'day', count: 30, step: DAY, timeUnitMs: 1 },
    { period: 'today', granularity: 'hour', count: 5, step: HOUR, timeUnitMs: 1_000 },
  ] as const)('keeps the $period running bucket in exact values and outside the drawing', ({ period, granularity, count, step, timeUnitMs }) => {
    const endMs = START + (count - 1) * step + MINUTE;
    const range = { startMs: START, endMs, granularity, timeZoneOffsetMinutes: 0 };
    const points = Array.from({ length: count }, (_, index) => ({
      id: String(index), x: (START + index * step) / timeUnitMs, y: index + 1,
    }));
    const series = [{ id: 'agent', label: 'Agent', points }];
    const model = projectUsageFlowModel(series, range, endMs + MINUTE, timeUnitMs, { relative: period });
    expect(model.drawn[0]?.points).toEqual(points.slice(0, -1));
    expect(model.trailingReading?.[0]?.points).toEqual([{ ...points.at(-1), partial: true }]);
    const exactPoints = [...model.drawn[0]!.points, ...model.trailingReading![0]!.points];
    expect(exactPoints.reduce((total, point) => total + (point.y ?? 0), 0)).toBe(count * (count + 1) / 2);
  });

  it.each(['hour', 'day'] as const)('draws the only admitted %s as partial', granularity => {
    const endMs = START + MINUTE;
    const range = { startMs: START, endMs, granularity, timeZoneOffsetMinutes: 0 };
    const period = { relative: granularity === 'hour' ? 'today' : '7days' } as const;
    const point = { id: 'first', x: START, y: 17 };
    const series = [{ id: 'agent', label: 'Agent', points: [point] }];
    const result = projectUsageFlowModel(series, range, endMs + MINUTE, 1, period);
    expect(result.drawn[0]?.points).toEqual([{ ...point, partial: true }]);
    expect(result.trailingReading).toBeNull();
  });

  it('keeps a finished custom range whose last mark shares the current bucket', () => {
    const endMs = START + 4 * DAY + MINUTE;
    const period = { startMs: START, endMs };
    const range = { ...period, granularity: 'day', timeZoneOffsetMinutes: 0 } as const;
    const series = [{ id: 'agent', label: 'Agent', points: Array.from({ length: 5 }, (_, index) => ({
      id: String(index), x: START + index * DAY, y: index + 1,
    })) }];
    expect(projectUsageFlowModel(series, range, endMs + MINUTE, 1, period))
      .toEqual({ drawn: series, trailingReading: null });
  });

  it('leaves a closed range intact including a measured zero at its end', () => {
    const endMs = START + 2 * DAY;
    const range = { startMs: START, endMs, granularity: 'day', timeZoneOffsetMinutes: 0 } as const;
    const series = [{ id: 'agent', label: 'Agent', points: [
      { id: 'first', x: START, y: 50 }, { id: 'last', x: START + DAY, y: 0 },
    ] }];
    expect(projectUsageFlowModel(series, range, endMs + DAY, 1, { startMs: START, endMs })).toEqual({ drawn: series, trailingReading: null });
  });
});

type Metrics = UsageAgentCalendar['days'][number]['totals'];
const metrics = (values: Partial<Metrics>): Metrics => ({
  tokens: null,
  eventCount: null,
  sessions: null,
  cost: null,
  busyMs: null,
  steeringCount: null,
  peakParallel: null,
  ...values,
});
const coverage = {
  accounting: 'complete_for_supplied_facts',
  busy: 'complete_for_supplied_facts',
  steering: 'complete_for_supplied_facts',
} as const;
type Leader = UsageAgentCalendar['days'][number]['leaders']['tokens'];
const none: Leader = {
  status: 'unavailable',
  agentIds: [],
  includesUnknown: false,
};
const leaders = (overrides: Partial<Record<keyof Metrics, Leader>> = {}) => ({
  tokens: none,
  eventCount: none,
  sessions: none,
  cost: none,
  busyMs: none,
  steeringCount: none,
  peakParallel: none,
  ...overrides,
});
const bucket = (
  dayIndex: number,
  totals: Partial<Metrics>,
  agents: readonly [string | null, Partial<Metrics>][] = [],
  leaderOverrides = {},
  hour: number | null = null,
) => {
  const startMs = START + dayIndex * DAY + (hour ?? 0) * 3_600_000;
  return {
    startMs,
    endMs: startMs + (hour === null ? DAY : 3_600_000),
    date: new Date(START + dayIndex * DAY).toISOString().slice(0, 10),
    weekday: new Date(START + dayIndex * DAY).getUTCDay(),
    hour,
    totals: metrics(totals),
    agents: agents.map(([agentId, values]) => ({
      agentId,
      metrics: metrics(values),
      coverage,
    })),
    leaders: leaders(leaderOverrides),
  };
};
const calendar = (input: Partial<UsageAgentCalendar>, cost?: NonNullable<UsageAgentCalendar['periodSummary']['totals']['cost']>): UsageAgentCalendar =>
  ({
    period: { startMs: START, endMs: START + 5 * DAY },
    timeZoneOffsetMinutes: 0,
    costMode: 'auto',
    coverage,
    days: [],
    weeks: [],
    hours: [],
    weekdayHourBuckets: [],
    hourOfDayBuckets: [],
    periodSummary: { totals: metrics(cost ? { cost } : {}), agents: [], leaders: leaders() },
    agentActiveDays: [],
    weeklyAgentMix: [],
    weeklyPeakParallel: [],
    dayNightActivity: null,
    machineKinds: { status: 'unavailable', reason: 'no_witnessed_kind' },
    ...input,
  }) satisfies UsageAgentCalendar;

function scoreCalendar(query: ReturnType<typeof normalizeUsageQuery>, spans: readonly (readonly [number, number])[]) {
  const slice = resolveUsagePageAggregation({
    queries: [query],
    howYouWork: [{ query, detail: { status: 'available', facts: spans.map(([startMs, endMs], index) => ({
      workId: `score-work-${index}`, evidenceId: `score-evidence-${index}`, agentId: 'codex',
      machineId: null, kind: 'busy' as const, startMs, endMs,
    })) } }],
  }, bundledUsageModelPriceCatalog).results[0]!;
  const owner = slice.howYouWork!.agentCalendar!;
  expect(owner.coverage.busy).toBe('complete_for_supplied_facts');
  return owner;
}

function scoreMinutes(model: ReturnType<typeof projectUsageScoreModel>): number {
  return model!.rows.flatMap(row => row.hours.flat()).reduce<number>((sum, minutes) => sum + (minutes ?? 0), 0);
}

describe('Usage chart models', () => {
  it('feeds planet art from recorded calendar days, actual weekly peaks and explicit unavailable evidence', () => {
    const value = calendar({
      period: { startMs: START, endMs: START + 4 * DAY },
      coverage: { ...coverage, accounting: 'partial' },
      days: [
        bucket(0, { eventCount: 3 }),
        bucket(1, { eventCount: 3 }),
        bucket(2, { eventCount: 0 }),
      ],
      agentActiveDays: [{ agentId: 'codex', days: 2, coverage: 'partial' }],
      periodSummary: {
        totals: metrics({ tokens: 10 }),
        leaders: leaders(),
        agents: [
          {
            agentId: 'codex',
            metrics: metrics({ tokens: 10 }),
            shares: { tokens: 1, cost: null },
            coverage,
          },
        ],
      },
      weeklyPeakParallel: [
        {
          startMs: START,
          endMs: START + 4 * DAY,
          peak: 2,
          coverage: 'partial',
        },
      ],
    });
    const models = projectUsagePlanetFamilyModels(value, null, START + 4 * DAY);
    expect(models.calendarArt.days.map((day) => day.level)).toEqual([
      4,
      4,
      0,
      null,
    ]);
    expect(models.calendarArt.bestStreakDays).toBe(2);
    expect(models.moons).toEqual({
      agents: [{ agentId: 'codex', share: 1, activeDays: 2 }],
      periodDays: 4,
    });
    expect(models.atmosphere?.weeks).toEqual([
      {
        startMs: START,
        endMs: START + 4 * DAY,
        peak: 2,
        coverage: { status: 'partial', method: 'runtime' },
      },
    ]);
    expect(models.projects.links).toBeNull();
    expect(models.galaxy).toBeNull();
  });
  it.each([
    [null, 'unknown', {}],
    [0, 'complete_for_supplied_facts', { activeDays: { active: 0, of: 1 }, peakParallel: 0, streak: { current: 0, best: 0 } }],
  ] as const)('keeps unrecorded portrait activity distinct from a measured %s', (eventCount, accountingCoverage, expected) => {
    const value = calendar({
      period: { startMs: START, endMs: START + DAY },
      coverage: { ...coverage, accounting: accountingCoverage },
      days: [bucket(0, { eventCount })],
      periodSummary: { totals: metrics({ eventCount, peakParallel: eventCount }), leaders: leaders(), agents: [] },
    });
    expect(projectUsagePortraitModel(value, START + DAY - 1)).toEqual(expected);
  });
  it.each([7, 30])(
    'counts all %s calendar dates including the partial current day in the private portrait',
    (days) => {
      const value = calendar({
        period: {
          startMs: START,
          endMs: START + (days - 1) * DAY + 10 * 3_600_000,
        },
        days: Array.from({ length: days }, (_, day) =>
          bucket(day, { eventCount: 1 }),
        ),
      });
      expect(
        projectUsagePortraitModel(value, value.period.endMs).activeDays,
      ).toEqual({ active: days, of: days });
    },
  );

  it('counts dates at the selected offset for a clipped period, excluding an exact end boundary', () => {
    const value = calendar({
      period: {
        startMs: START + 23 * 3_600_000,
        endMs: START + 3 * DAY - 2 * 3_600_000,
      },
      timeZoneOffsetMinutes: 120,
    });
    expect(
      projectUsagePortraitModel(value, value.period.endMs).activeDays?.of,
    ).toBe(2);
  });
  it('keeps unavailable phone-answer observations unknown beside observed zero steering', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
      includeActivity: true,
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            acceptedInputs: [],
            facts: [
              {
                workId: 'one',
                evidenceId: 'one',
                agentId: 'claude',
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + 60_000,
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(slice.howYouWork!.steering!.inputsObserved).toBe(true);
    const row = projectUsageSteeringModel(slice)!.rows[0]!;
    // Busy with no steer and no phone answer: a measured zero the body says once, not a flat lane (R8 #5).
    expect(usageSteeringRecorded(projectUsageSteeringModel(slice)!)).toBe(false);
    expect(row.steers).toBe(0);
    expect(row.steersByHour).toEqual(Array(24).fill(0));
    expect(row.phoneAnswers).toBeNull();
    expect(row.phoneAnswersByHour).toEqual(Array(24).fill(null));
  });
  it('keeps phone answers unknown when the only observed answer has no device category', () => {
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + DAY }, includeActivity: true });
    const details = {
      status: 'partial' as const,
      facts: [{ workId: 'codex-turn', evidenceId: 'busy', agentId: 'codex', machineId: null,
        kind: 'busy' as const, startMs: START, endMs: START + MINUTE }],
      acceptedInputs: [],
    };
    const project = (answeringClientCategory?: 'desktop' | 'ios') => projectUsageSteeringModel(resolveUsagePageAggregation({
      queries: [query], howYouWork: [{ query, detail: { ...details, permissions: [{
        requestId: 'p', workId: 'codex-turn', requestedAtMs: START, decidedAtMs: START + 1,
        toolId: 'shell', answeringClientCategory: answeringClientCategory ?? null,
      }] } }],
    }, bundledUsageModelPriceCatalog).results[0]!)!.rows[0]!;
    expect(project().phoneAnswers).toBeNull();
    expect(project().phoneAnswersByHour).toEqual(Array(24).fill(null));
    expect(project('desktop').phoneAnswers).toBe(0);
    expect(project('ios').phoneAnswers).toBe(1);
  });

  it('leaves busy duration unknown for a steering row with only a wait interval', () => {
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + DAY }, includeActivity: true });
    const project = (kind: 'user_wait' | 'busy') => resolveUsagePageAggregation({
      queries: [query], howYouWork: [{ query, detail: {
        status: 'partial',
        facts: [{ workId: 'w', evidenceId: 'interval', agentId: 'claude', machineId: null,
          kind, startMs: START, endMs: START + MINUTE }],
        acceptedInputs: [{ workId: 'w', inputId: 'steer', turnId: 'open', deliveryKind: 'steer',
          acceptedAtMs: START + 1 }],
      } }],
    }, bundledUsageModelPriceCatalog).results[0]!.howYouWork!.steering!.byAgent[0]!;
    expect(project('user_wait')).toMatchObject({ steeringCount: 1, busyMs: null });
    expect(project('busy')).toMatchObject({ steeringCount: 1, busyMs: MINUTE });
  });

  it('preserves the known in-period merge count even before calendar evidence arrives', () => {
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + DAY } });
    const slice = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!;
    const mergedOutcomes = { period: { startMs: START, endMs: START + DAY }, timeZoneOffsetMinutes: 0,
      attributionBasis: 'contribution_count' as const, linkedMergedCount: 12,
      mergedInPeriodCount: 3, outsidePeriodMergedCount: 7, undatedMergedCount: 2, mergeWeeks: [], outcomes: [] };
    expect(projectUsageRecordFacts({ ...slice, mergedOutcomes }, 'tokens', START + DAY)).toMatchObject({ mergedPrs: 3 });
  });
  it('does not publish an in-progress personal record from an accounting-only calendar', () => {
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + DAY }, includeActivity: true });
    const input = {
      queries: [query], howYouWork: [{ query, detail: { status: 'partial' as const,
        facts: [{ workId: 'a', evidenceId: 'a', agentId: 'claude', machineId: null,
          kind: 'busy' as const, startMs: START, endMs: START + MINUTE }] } }],
    };
    const catalog = bundledUsageModelPriceCatalog;
    const settled = resolveUsagePageAggregation(input, catalog).results[0]!;
    expect(projectUsageRecordFacts(settled, 'busy', START + DAY)?.peakParallel).toMatchObject({ count: 1 });
    const reading = { ...settled, sources: settled.sources.map(source => source.source === 'how_you_work'
      ? { source: source.source, status: 'pending' as const } : source) };
    expect(projectUsageRecordFacts(reading, 'busy', START + DAY)).toBeNull();
  });

  it('orders Human loop and Run length members like the other Agent charts, Unknown last, and omits members with nothing to show', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
      includeActivity: true,
    });
    const hour = 3_600_000;
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            facts: [
              {
                workId: 'lost',
                evidenceId: 'lost',
                agentId: null,
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + hour,
              },
              {
                workId: 'c',
                evidenceId: 'c',
                agentId: 'codex',
                machineId: null,
                kind: 'busy',
                startMs: START + hour,
                endMs: START + 3 * hour,
              },
              {
                workId: 'a',
                evidenceId: 'a',
                agentId: 'claude',
                machineId: null,
                kind: 'busy',
                startMs: START + hour,
                endMs: START + 2 * hour,
              },
            ],
            closedTurns: [
              {
                workId: 'lost',
                agentId: null,
                status: 'completed',
                startMs: START,
                endMs: START + hour,
              },
              {
                workId: 'a',
                agentId: 'claude',
                status: 'completed',
                startMs: START + hour,
                endMs: START + 2 * hour,
              },
            ],
            acceptedInputs: [],
            permissions: [
              // Answered from a desktop on work no Agent claims: no busy time, no steer and no phone answer to show.
              {
                requestId: 'p',
                workId: 'orphan',
                requestedAtMs: START,
                decidedAtMs: START + 1000,
                toolId: 'shell',
                answeringClientCategory: 'desktop',
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(
      projectUsageSteeringModel(slice)!.rows.map((row) => row.agentId),
    ).toEqual(['claude', 'codex', null]);
    expect(
      projectUsageRunLengthModel(slice)!.rows.map((row) => row.agentId),
    ).toEqual(['claude', null]);
  });
  it('keeps cropped-only evidence and a zero-p90 member with recorded positive duration', () => {
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + DAY }, includeActivity: true });
    const cropped = { workId: 'cropped', agentId: 'claude', status: 'completed' as const, startMs: START - 10, endMs: START + 10 };
    const slice = (closedTurns: readonly (typeof cropped)[]) => resolveUsagePageAggregation({ queries: [query],
      howYouWork: [{ query, detail: { status: 'partial', facts: [], closedTurns, acceptedInputs: [] } }] },
    bundledUsageModelPriceCatalog).results[0]!;
    expect.soft(projectUsageRunLengthModel(slice([cropped]))).toMatchObject({ rows: [], sampleCount: 0, openCount: 0, croppedCount: 1 });
    const turns = Array.from({ length: 11 }, (_, i) => ({ ...cropped,
      workId: String(i), startMs: START + i, endMs: START + i + (i === 10 ? 100 : 0) }));
    expect(projectUsageRunLengthModel(slice([cropped, ...turns]))).toMatchObject({
      sampleCount: 11, croppedCount: 1, rows: [{ agentId: 'claude', p90Ms: 0, samples: 11 }],
    });
  });
  it('omits a Run length member whose every closed turn took no wall time (R8 #5)', () => {
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + DAY }, includeActivity: true });
    const hour = 3_600_000;
    const slice = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, detail: { status: 'partial',
      facts: [{ workId: 'a', evidenceId: 'a', agentId: 'claude', machineId: null, kind: 'busy', startMs: START, endMs: START + hour }],
      closedTurns: [
        { workId: 'a', agentId: 'claude', status: 'completed', startMs: START, endMs: START + hour },
        { workId: 'k', agentId: 'kimi', status: 'completed', startMs: START + hour, endMs: START + hour },
      ],
      acceptedInputs: [] } }] }, bundledUsageModelPriceCatalog).results[0]!;
    expect(projectUsageRunLengthModel(slice)!.rows.map((row) => row.agentId)).toEqual(['claude']);
  });
  it('omits an Unknown Human loop member whose only fact is a non-phone answer', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
      includeActivity: true,
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            facts: [
              {
                workId: 'a',
                evidenceId: 'a',
                agentId: 'claude',
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + 60_000,
              },
            ],
            acceptedInputs: [],
            permissions: [
              {
                requestId: 'p',
                workId: 'orphan',
                requestedAtMs: START,
                decidedAtMs: START + 1000,
                toolId: 'shell',
                answeringClientCategory: 'desktop',
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    expect(
      projectUsageSteeringModel(slice)!.rows.map((row) => row.agentId),
    ).toEqual(['claude']);
  });
  it('keeps sub-bin concurrency peaks and wait bands at the actual witnessed boundaries', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
      includeActivity: true,
    });
    const minute = 60_000;
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            facts: [
              {
                workId: 'one',
                evidenceId: 'one',
                agentId: 'claude',
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + 5 * minute,
              },
              {
                workId: 'two',
                evidenceId: 'two',
                agentId: 'codex',
                machineId: null,
                kind: 'busy',
                startMs: START + minute,
                endMs: START + 2 * minute,
              },
              {
                workId: 'one',
                evidenceId: 'wait',
                agentId: 'claude',
                machineId: null,
                kind: 'user_wait',
                startMs: START + 3 * minute,
                endMs: START + 4 * minute,
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const day = slice.howYouWork!.agentCalendar!.days[0]!;
    const model = projectUsageDayModel(slice, day)!;
    expect(model.peak).toEqual({
      count: 2,
      atHour: 1 / 60,
      byAgent: [
        { agentId: 'claude', count: 1 },
        { agentId: 'codex', count: 1 },
      ],
    });
    // The line rises to the same overlap, though it is over within a minute of its quarter-hour.
    expect(model.atOnce[0]).toBe(2);
    expect(Math.max(...model.atOnce)).toBe(model.peak.count);
    expect(model.atOnce[1]).toBe(0);
    expect(model.waitCount).toBe(1);
    expect(
      model.lanes
        .find((lane) => lane.agentId === 'claude')!
        .spans.flatMap((span) => span.waits),
    ).toEqual([[3 / 60, 4 / 60]]);
  });

  it('shows a recorded wait on its actual day when there is no busy time', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + 3 * DAY },
      timeZoneOffsetMinutes: 0,
      includeActivity: true,
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [{
        query,
        detail: {
          status: 'partial',
          facts: [{
            workId: 'wait-only',
            evidenceId: 'wait-only',
            agentId: 'claude',
            machineId: null,
            kind: 'user_wait',
            startMs: START + 2 * DAY - 5 * MINUTE,
            endMs: START + 2 * DAY,
          }],
        },
      }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const { agentCalendar: calendar, intervals } = slice.howYouWork!;
    const explicit = resolveUsageChartDay(calendar!, '2026-09-08');
    expect(projectUsageDayModel(slice, explicit!)?.waitCount).toBe(1);
    const selected = resolveUsageChartDay(calendar!, undefined, intervals);
    expect(selected?.date).toBe('2026-09-08');
    expect(projectUsageDayModel(slice, selected!)).toMatchObject({
      peak: { count: 0 },
      waitCount: 1,
      lanes: [{ agentId: 'claude', agentTimeMs: 0 }],
    });
  });

  it('keeps Score minute precision and simultaneous Agent time rather than clipping it to one wall hour', () => {
    const value = calendar({
      weeks: [{ ...bucket(0, { busyMs: 7_201_000 }), endMs: START + 7 * DAY }],
      hours: [
        bucket(
          0,
          { busyMs: 7_201_000 },
          [['codex', { busyMs: 7_201_000 }]],
          {},
          9,
        ),
      ],
    });
    expect(
      projectUsageScoreModel(value, undefined)!.rows[0]!.hours[0]![9],
    ).toBeCloseTo(7_201_000 / 60_000);
  });

  it('retains unknown-only witnessed busy work in Score', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
      includeActivity: true,
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            facts: [
              {
                workId: 'unknown',
                evidenceId: 'unknown',
                agentId: null,
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + 60_000,
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const score = projectUsageScoreModel(
      slice.howYouWork!.agentCalendar!,
      undefined,
    );
    expect(score?.rows.map((row) => row.agentId)).toEqual([null]);
    expect(score?.rows[0]?.hours[0]?.[0]).toBe(1);
  });

  it('keeps partial-range day clocks and Score weekdays on the query calendar, with out-of-range hours unknown', () => {
    const hour = 3_600_000;
    const query = normalizeUsageQuery({
      period: { startMs: START + DAY + 9 * hour, endMs: START + 3 * DAY },
      timeZoneOffsetMinutes: 120,
      includeActivity: true,
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            facts: [
              {
                workId: 'one',
                evidenceId: 'one',
                agentId: 'codex',
                machineId: null,
                kind: 'busy',
                startMs: START + DAY + 9 * hour,
                endMs: START + DAY + 10 * hour,
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const owner = slice.howYouWork!.agentCalendar!;
    expect(projectUsageDayModel(slice, owner.days[0]!)!.peak.atHour).toBe(11);
    const score = projectUsageScoreModel(owner, undefined)!;
    expect(score.weekStart).toBe('2026-09-08');
    expect(score.rows[0]!.hours[0]![10]).toBeNull();
    expect(score.rows[0]!.hours[0]![11]).toBe(60);
  });

  it('says how long an Agent was busy in the hour, never two Sessions side by side added up, and keeps their agent time', () => {
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + DAY }, includeActivity: true });
    // Two Codex Sessions share 09:00–09:50; Claude works 09:30–10:00.
    const facts = [['a', 'codex', 0, 50], ['b', 'codex', 0, 50], ['c', 'claude', 30, 60]] as const;
    const slice = resolveUsagePageAggregation({ queries: [query], howYouWork: [{ query, detail: { status: 'available', facts: facts.map(([id, agentId, from, to]) => ({
      workId: id, evidenceId: id, agentId, machineId: null, kind: 'busy' as const, startMs: START + 9 * HOUR + from * MINUTE, endMs: START + 9 * HOUR + to * MINUTE,
    })) } }] }, bundledUsageModelPriceCatalog).results[0]!;
    const { agentCalendar, intervals } = slice.howYouWork!;
    const score = projectUsageScoreModel(agentCalendar!, undefined, intervals)!;
    expect(score.busyInHour).toBe(true);
    expect(score.rows.map(row => [row.agentId, row.hours[0]![9]])).toEqual([['codex', 50], ['claude', 30]]);
    expect(score.combineHours!(['codex', 'claude'])[0]![9]).toBe(60);
    expect(score.agentMinutes).toBe(130);
    // Without the spans the hour can only be added up, and the chart then says agent time.
    const added = projectUsageScoreModel(agentCalendar!, undefined)!;
    expect(added.busyInHour).toBe(false);
    expect(added.rows[0]!.hours[0]![9]).toBe(100);
  });

  it('keeps work from both calendar weeks in a rolling seven-day Score', () => {
    const hour = 3_600_000;
    const query = normalizeUsageQuery({
      period: { startMs: START + 3 * DAY, endMs: START + 10 * DAY },
      includeActivity: true,
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [{ query, detail: { status: 'partial', facts: [3, 9].map(day => ({
        workId: `work-${day}`, evidenceId: `work-${day}`, agentId: 'codex',
        machineId: null, kind: 'busy' as const, startMs: START + day * DAY,
        endMs: START + day * DAY + hour,
      })) } }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const score = projectUsageScoreModel(slice.howYouWork!.agentCalendar!, undefined)!;
    expect(score.busiestWeek).toBe(false);
    expect(score.weekStart).toBe('2026-09-10');
    expect(score.rows[0]?.hours.map(day => day[0])).toEqual([60, null, null, null, null, null, 60]);
  });

  it('draws two partial Mondays under seven days apart as their own dates and clips each drill to its parent', () => {
    const secondMonday = START + 7 * DAY;
    const query = normalizeUsageQuery({
      period: { startMs: START + 12 * HOUR, endMs: secondMonday + 10 * HOUR },
      timeZoneOffsetMinutes: 0,
      includeActivity: true,
    });
    const owner = scoreCalendar(query, [
      [START + 12 * HOUR + 15 * MINUTE, START + 12 * HOUR + 45 * MINUTE],
      [secondMonday + 8 * HOUR + 15 * MINUTE, secondMonday + 9 * HOUR + 15 * MINUTE],
    ]);
    const score = projectUsageScoreModel(owner, undefined)!;
    expect(score).toMatchObject({ busiestWeek: false, weekStart: '2026-09-07', endDate: '2026-09-14', dayCount: 8 });
    expect(score.rows[0]!.hours[0]!.slice(11, 14)).toEqual([null, 30, 0]);
    expect(score.rows[0]!.hours[7]!.slice(7, 12)).toEqual([0, 45, 15, null, null]);
    expect(scoreMinutes(score) * MINUTE).toBe(owner.periodSummary.totals.busyMs);

    const firstDrill = projectUsageScoreModel(owner, '2026-09-07')!;
    const lastDrill = projectUsageScoreModel(owner, '2026-09-14')!;
    expect(firstDrill.rows[0]!.hours[0]!.slice(11, 14)).toEqual([null, 30, 0]);
    expect(lastDrill.rows[0]!.hours[0]!.slice(8, 12)).toEqual([45, 15, null, null]);
    expect(scoreMinutes(firstDrill) + scoreMinutes(lastDrill)).toBe(scoreMinutes(score));
  });

  it('reads every hour of the busiest whole week on the query calendar', () => {
    const localMonday = START - 330 * MINUTE;
    const query = normalizeUsageQuery({ period: { startMs: localMonday, endMs: localMonday + 14 * DAY },
      timeZoneOffsetMinutes: 330, includeActivity: true });
    const owner = scoreCalendar(query, [[localMonday + HOUR, localMonday + 2 * HOUR], [localMonday + 8 * DAY, localMonday + 8 * DAY + 30 * MINUTE]]);
    const score = projectUsageScoreModel(owner, undefined)!;
    expect(score.busiestWeek).toBe(true);
    expect(score.rows[0]!.hours.flat()).toEqual(Array.from({ length: 168 }, (_, index) => index === 1 ? 60 : 0));
  });

  it('leaves out-of-period weekday hours unknown for a Session-scoped read', () => {
    const query = normalizeUsageQuery({ session: 'score-fixture',
      period: { startMs: START + 16 * HOUR, endMs: START + 7 * DAY + 13 * HOUR },
      timeZoneOffsetMinutes: 120, includeActivity: true });
    const owner = scoreCalendar(query, [[START + 16 * HOUR, START + 17 * HOUR]]);
    const score = projectUsageScoreModel(owner, undefined)!;
    expect(score.busiestWeek).toBe(false);
    expect(score.dayCount).toBe(8);
    expect(score.rows[0]!.hours[0]!.slice(14, 20)).toEqual([null, null, null, null, 60, 0]);
    expect(scoreMinutes(score) * MINUTE).toBe(owner.periodSummary.totals.busyMs);
  });

  it('conserves rolling seven-day Score time when it crosses eight local dates', () => {
    const start = START + 3 * DAY + 7 * HOUR; // Thursday 12:30 at UTC+05:30.
    const end = start + 7 * DAY;
    const query = normalizeUsageQuery({ period: { startMs: start, endMs: end },
      timeZoneOffsetMinutes: 330, includeActivity: true });
    const owner = scoreCalendar(query, [[start + 30 * MINUTE, start + HOUR], [end - HOUR, end - 30 * MINUTE]]);
    const score = projectUsageScoreModel(owner, undefined)!;
    expect(score).toMatchObject({ busiestWeek: false, dayCount: 8 });
    expect(score.rows[0]!.hours[0]!.slice(10, 15)).toEqual([null, null, null, 30, 0]);
    expect(score.rows[0]!.hours[7]!.slice(10, 15)).toEqual([0, 30, null, null, null]);
    expect(scoreMinutes(score) * MINUTE).toBe(owner.periodSummary.totals.busyMs);
  });

  it('keeps witnessed work with unknown Agent attribution instead of inventing an identity or dropping the lane', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
      includeActivity: true,
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            facts: [
              {
                workId: 'unknown',
                evidenceId: 'unknown',
                agentId: null,
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + 60_000,
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const model = projectUsageDayModel(
      slice,
      slice.howYouWork!.agentCalendar!.days[0]!,
    )!;
    expect(model.lanes.map((lane) => [lane.agentId, lane.agentTimeMs])).toEqual(
      [[null, 60_000]],
    );
    expect(model.peak.byAgent).toEqual([{ agentId: null, count: 1 }]);
  });

  it('does not give a cost River token shares or replace its unavailable total with zero', () => {
    const usd = (amountUsd: number) => ({
      amountUsd,
      currency: 'USD',
      source: 'provider',
      kind: 'reported' as const,
    });
    const weeks = [0, 7].map((day) => ({
      ...bucket(day, { tokens: 100, cost: usd(10) }, [
        ['claude', { tokens: 90, cost: usd(2) }],
        ['codex', { tokens: 10, cost: usd(8) }],
      ]),
      endMs: START + (day + 7) * DAY,
    }));
    const value = calendar({
      period: { startMs: START, endMs: START + 14 * DAY },
      weeks,
      weeklyAgentMix: weeks.map((week) => ({
        startMs: week.startMs,
        endMs: week.endMs,
        mix: [
          { agentId: 'claude', share: 0.9, coverage: 'partial' },
          { agentId: 'codex', share: 0.1, coverage: 'partial' },
        ],
      })),
    }, usd(20));
    expect(projectUsageRiverModel(value, 'cost')!.weeks[0]!.shares).toEqual([
      { agentId: 'claude', share: 0.2 },
      { agentId: 'codex', share: 0.8 },
    ]);
    expect(
      projectUsageRiverModel(
        {
          ...value,
          weeks: weeks.map((week) => ({
            ...week,
            totals: metrics({ tokens: 100 }),
          })),
        },
        'cost',
      )!.weeks[0]!.total,
    ).toBeNull();
    expect(
      projectUsageRiverModel(
        {
          ...value,
          period: { ...value.period, endMs: START + 8 * DAY },
          weeks: [weeks[0]!, { ...weeks[1]!, endMs: START + 8 * DAY }],
        },
        'cost',
      )!.weeks,
    ).toHaveLength(2);
  });

  it('preserves unknown River compositions separately from measured empty weeks', () => {
    const usd = (amountUsd: number) => ({ amountUsd, currency: 'USD', source: 'provider', kind: 'reported' as const });
    const weeks = [
      bucket(0, {}),
      bucket(7, { tokens: 0, cost: usd(0) }),
      bucket(14, { tokens: 10, cost: usd(2) }, [['claude', { tokens: 10, cost: usd(2) }]]),
    ].map(week => ({ ...week, endMs: week.startMs + 7 * DAY }));
    const value = calendar({
      period: { startMs: START, endMs: START + 21 * DAY }, weeks,
      coverage: { ...coverage, accounting: 'partial' },
      weeklyAgentMix: [{ startMs: weeks[2]!.startMs, endMs: weeks[2]!.endMs,
        mix: [{ agentId: 'claude', share: 1, coverage: 'partial' }] }],
    }, usd(2));
    for (const metric of ['tokens', 'cost'] as const) {
      expect(projectUsageRiverModel(value, metric)?.weeks.map(week => week.shares))
        .toEqual([null, [], [{ agentId: 'claude', share: 1 }]]);
    }
  });

  it('keeps a measured River total with missing composition distinct from a measured zero', () => {
    const weeks = [
      bucket(0, { tokens: 12 }, [['claude', { tokens: 12 }]]),
      bucket(7, { tokens: 38 }),
      bucket(14, { tokens: 0 }),
    ].map(week => ({ ...week, endMs: week.startMs + 7 * DAY }));
    const value = calendar({
      period: { startMs: START, endMs: START + 21 * DAY },
      weeks,
      weeklyAgentMix: [
        { startMs: weeks[0]!.startMs, endMs: weeks[0]!.endMs,
          mix: [{ agentId: 'claude', share: 1, coverage: 'partial' }] },
        { startMs: weeks[1]!.startMs, endMs: weeks[1]!.endMs, mix: [] },
        { startMs: weeks[2]!.startMs, endMs: weeks[2]!.endMs, mix: [] },
      ],
    });
    expect(projectUsageRiverModel(value, 'tokens')?.weeks.map(({ total, shares }) => [total, shares]))
      .toEqual([[12, [{ agentId: 'claude', share: 1 }]], [38, null], [0, []]]);
  });

  it('retains both clipped weeks and nullable members from the canonical weekly mix', () => {
    const startMs = START + 3 * DAY,
      endMs = START + 10 * DAY + 3_600_000;
    const weeks = [
      { ...bucket(3, { tokens: 100 }), startMs, endMs: START + 7 * DAY },
      { ...bucket(7, { tokens: 200 }), endMs },
    ];
    const value = calendar({
      period: { startMs, endMs },
      weeks,
      weeklyAgentMix: weeks.map((week) => ({
        startMs: week.startMs,
        endMs: week.endMs,
        mix: [
          { agentId: null, share: 0.25, coverage: 'partial' },
          { agentId: 'codex', share: 0.75, coverage: 'partial' },
        ],
      })),
    });
    expect(projectUsageRiverModel(value, 'tokens')?.weeks).toEqual(
      weeks.map((week) => ({
        start: week.date,
        end: new Date(week.endMs - 1).toISOString().slice(0, 10),
        partial: true,
        total: week.totals.tokens,
        shares: [
          { agentId: null, share: 0.25 },
          { agentId: 'codex', share: 0.75 },
        ],
      })),
    );
  });
  // USAGE-ACCEPT 1121 #11: at 7D the river drew two clipped weeks as one swoop. It draws once two complete weeks exist,
  // as its empty state says; the model keeps the clipped weeks for the values.
  it('draws the river only once the period holds two complete weeks', () => {
    const clipped = [
      { ...bucket(3, { tokens: 100 }), startMs: START + 3 * DAY, endMs: START + 7 * DAY },
      { ...bucket(7, { tokens: 200 }), endMs: START + 10 * DAY },
    ];
    const short = projectUsageRiverModel(calendar({ period: { startMs: START + 3 * DAY, endMs: START + 10 * DAY }, weeks: clipped,
      weeklyAgentMix: clipped.map(week => ({ startMs: week.startMs, endMs: week.endMs, mix: [{ agentId: 'codex', share: 1, coverage: 'partial' }] })) }), 'tokens')!;
    expect(short.weeks).toHaveLength(2);
    expect(usageRiverHasShape(short)).toBe(false);
    const whole = [0, 7].map(day => ({ ...bucket(day, { tokens: 100 }), endMs: START + (day + 7) * DAY }));
    const long = projectUsageRiverModel(calendar({ period: { startMs: START, endMs: START + 14 * DAY }, weeks: whole,
      weeklyAgentMix: whole.map(week => ({ startMs: week.startMs, endMs: week.endMs, mix: [{ agentId: 'codex', share: 1, coverage: 'partial' }] })) }), 'tokens')!;
    expect(usageRiverHasShape(long)).toBe(true);
  });
  // VISUAL-344 D12: a 30-day period of empty complete weeks and one part week with usage drew one full-height sliver at the
  // plot's edge. Empty weeks are no course: the river needs two complete weeks that recorded usage.
  it('keeps the river empty while fewer than two complete weeks recorded usage', () => {
    const weeks = [0, 7, 14, 21].map(day => ({ ...bucket(day, { tokens: 0 }), endMs: START + (day + 7) * DAY }));
    const lastWeek = { ...bucket(28, { tokens: 34 }), endMs: START + 30 * DAY };
    const all = [...weeks, lastWeek];
    const sparse = projectUsageRiverModel(calendar({ period: { startMs: START, endMs: START + 30 * DAY }, weeks: all,
      weeklyAgentMix: all.map(week => ({ startMs: week.startMs, endMs: week.endMs, mix: [{ agentId: 'claude', share: 1, coverage: 'partial' }] })) }), 'tokens')!;
    expect(sparse.weeks.filter(week => !week.partial).length).toBeGreaterThanOrEqual(2);
    expect(usageRiverHasShape(sparse)).toBe(false);
  });
  // USAGE-ACCEPT 1118 #19: asked to colour by the leading Agent with no day's leader known, the sky draws intensity,
  // so the model (and the caption that reads it) says intensity too.
  it('colours Sky of days by intensity when no day has a known leader', () => {
    const days = [bucket(0, { tokens: 900, eventCount: 3 }), bucket(1, { tokens: 10, eventCount: 2 })];
    expect(projectUsageSkyModel(calendar({ days }), 'tokens', 'leadingAgent', START + 2 * DAY, { relative: '7days' }).colourBy).toBe('intensity');
    const led = [bucket(0, { tokens: 900, eventCount: 3 }, [], { tokens: { status: 'leading', agentIds: ['codex'], includesUnknown: false } })];
    expect(projectUsageSkyModel(calendar({ days: led }), 'tokens', 'leadingAgent', START + 2 * DAY, { relative: '7days' }).colourBy).toBe('leadingAgent');
  });
  // USAGE-DESIGN-PASS-57 #15: a streak bracket that spans a day the sky draws as "Not recorded" contradicts its own card.
  it('brackets a Sky of days streak only over the days it draws as active', () => {
    const days = [bucket(3, { busyMs: 3_600_000, eventCount: 3 }), bucket(4, { busyMs: null, eventCount: 2 })];
    const model = projectUsageSkyModel(calendar({ days }), 'busy', 'intensity', START + 4 * DAY + 11 * HOUR, { relative: '7days' });
    expect(model.days.slice(3).map(day => day.state)).toEqual(['active', 'unknown']);
    expect(model.best).toEqual({ days: 2 });
    expect(model.current).toEqual({ days: 2 });
  });
  it('keeps busy days with no recorded usage out of the usage streak', () => {
    const days = [bucket(3, { busyMs: HOUR }), bucket(4, { busyMs: 2 * HOUR })];
    const model = projectUsageSkyModel(calendar({ days }), 'busy', 'intensity', START + 4 * DAY + 11 * HOUR, { relative: '7days' });
    expect(model.days.slice(3).map(day => day.state)).toEqual(['active', 'active']);
    expect(model.current).toBeNull();
  });
  // r227 #76: at 11 AM the running day is a small amount, never a finished day the line dives to.
  it('makes a historical partial cost distinct from both a running day and a measured zero', () => {
    const cost = (amountUsd: number) => ({ amountUsd, currency: 'USD', kind: 'reported' as const, source: 'provider_reported' });
    const days = [
      bucket(0, { cost: { ...cost(12), partial: true } }),
      bucket(1, { cost: { ...cost(0), partial: true } }),
      bucket(2, { cost: cost(0) }),
    ];
    const model = projectUsageSkyModel(calendar({ days }, { ...cost(12), partial: true }), 'cost', 'intensity', START + 10 * DAY, { startMs: START, endMs: START + 3 * DAY });
    expect(model.days.slice(0, 3)).toEqual([
      { date: days[0]!.date, state: 'active', value: 12, leader: null, incomplete: true },
      { date: days[1]!.date, state: 'unknown' },
      { date: days[2]!.date, state: 'inactive', value: 0 },
    ]);
  });

  it('colours a day by the same selected Agent costs as Daily usage when calendar attribution is unavailable', () => {
    const dated = bucket(0, { cost: { amountUsd: 15, currency: 'USD', kind: 'reported', source: 'provider_reported' } });
    const selection = { kind: 'reported', mode: 'auto', currency: 'USD' } as const;
    const timeline = [{ bucketStartMs: START, bucketEndMs: START + DAY, leaders: [
      { key: 'codex:subprocess', eventCount: 2, cost: { reportedUsd: 5, estimatedUsd: null, currency: 'USD' } },
      { key: 'codex:native', eventCount: 7, cost: { reportedUsd: 5, estimatedUsd: null, currency: 'USD' } },
      { key: 'claude', eventCount: 5, cost: { reportedUsd: 5, estimatedUsd: null, currency: 'USD' } },
    ] }];
    const model = projectUsageSkyModel(calendar({ days: [dated] }, dated.totals.cost!), 'cost', 'leadingAgent', START + DAY,
      { startMs: START, endMs: START + DAY }, { timeline, selection });
    expect(model.days[0]?.leader).toEqual({ kind: 'agent', agentId: 'codex' });
  });

  it('preserves the lower bound of a witnessed Sky streak with partial accounting', () => {
    const days = [0, 1, 2].map(day => bucket(day, { tokens: 10, eventCount: 1 }));
    const project = (accounting: UsageAgentCalendar['coverage']['accounting']) => projectUsageSkyModel(calendar({
      coverage: { ...coverage, accounting }, days, period: { startMs: START, endMs: START + 3 * DAY },
    }), 'tokens', 'leadingAgent', START + 3 * DAY,
    { startMs: START, endMs: START + 3 * DAY });
    expect(project('partial')).toMatchObject({ best: { days: 3 }, streakLowerBound: true });
    expect(project('complete_for_supplied_facts')).not.toHaveProperty('streakLowerBound');
  });

  it('marks only the day still running as partial on Sky of days', () => {
    const days = [bucket(3, { tokens: 900, eventCount: 3 }), bucket(4, { tokens: 10, eventCount: 1 })];
    const running = projectUsageSkyModel(calendar({ days }), 'tokens', 'intensity', START + 4 * DAY + 11 * HOUR, { relative: '7days' });
    expect(running.days.map(day => day.partial === true)).toEqual([false, false, false, false, true]);
    const ended = projectUsageSkyModel(calendar({ days }), 'tokens', 'intensity', START + 5 * DAY + HOUR, { relative: '7days' });
    expect(ended.days.some(day => day.partial)).toBe(false);
  });
  // J-B55: a "Last 7 days" read ends at its read clock; the render comes later. Today stays partial on that calendar.
  it('marks today partial for a normal relative read rendered after it was read', () => {
    const readAt = START + 6 * DAY + 11 * HOUR;
    const period = resolveUsageQueryPeriod(normalizeUsageQuery({ period: { relative: '7days' }, timeZoneOffsetMinutes: 0 }), readAt);
    const days = [bucket(5, { tokens: 900, eventCount: 3 }), bucket(6, { tokens: 10, eventCount: 1 })];
    const model = projectUsageSkyModel(calendar({ period: { startMs: period.startMs!, endMs: period.endMs! }, days }), 'tokens', 'intensity',
      readAt + 4 * MINUTE, { relative: '7days' });
    const fixed = projectUsageSkyModel(calendar({ period: { startMs: period.startMs!, endMs: period.endMs! }, days }), 'tokens', 'intensity',
      readAt + 4 * MINUTE, period);
    expect(fixed.days.some(day => day.partial)).toBe(false);
    expect(model.days.map(day => day.partial === true)).toEqual([false, false, false, false, false, false, true]);
    // A closed day stays closed, even when its read and render fall on a later day.
    const ended = projectUsageSkyModel(calendar({ period: { startMs: START, endMs: START + 5 * DAY }, days }), 'tokens', 'intensity',
      START + 5 * DAY + HOUR, { relative: '7days' });
    expect(ended.days.some(day => day.partial)).toBe(false);
  });
  it('does not turn an absent day of partial evidence into measured inactivity', () => {
    const model = projectUsageSkyModel(
      calendar({ coverage: { ...coverage, busy: 'partial' } }),
      'busy',
      'intensity',
      START + DAY,
      { relative: '7days' },
    );
    expect(model.days.every((day) => day.state === 'unknown')).toBe(true);
  });
  it('reads the selected metric on Sky of days and keeps ties, unattributed and unrecorded days distinct', () => {
    const model = projectUsageSkyModel(
      calendar({
        days: [
          bucket(0, { tokens: 900, steeringCount: 4, eventCount: 3 }, [], {
            steeringCount: {
              status: 'leading',
              agentIds: ['codex'],
              includesUnknown: false,
            },
          }),
          bucket(1, { tokens: 10, steeringCount: 2, eventCount: 2 }, [], {
            steeringCount: {
              status: 'tied',
              agentIds: ['claude', 'codex'],
              includesUnknown: false,
            },
          }),
          bucket(2, { tokens: 50, steeringCount: 1, eventCount: 1 }, [], {
            steeringCount: {
              status: 'unattributed',
              agentIds: [],
              includesUnknown: true,
            },
          }),
          bucket(3, { tokens: 70, steeringCount: null, eventCount: 1 }),
        ],
      }),
      'steering',
      'leadingAgent',
      START + 4 * DAY,
      { relative: '7days' },
    );
    expect(
      model.days.map((day) => [
        day.state,
        day.value ?? null,
        day.leader ?? null,
      ]),
    ).toEqual([
      ['active', 4, { kind: 'agent', agentId: 'codex' }],
      ['active', 2, { kind: 'tie', agentIds: ['claude', 'codex'] }],
      ['active', 1, { kind: 'unknown' }],
      // A day whose steering is not known is not a quiet day.
      ['unknown', null, null],
      ['inactive', null, null],
    ]);
  });

  it('gives a context-only Agent an unknown share instead of zero and keeps unknown attribution in the denominator', () => {
    const shares = projectUsageAgentShares(
      calendar({
        periodSummary: {
          totals: metrics({ tokens: 400 }),
          leaders: leaders(),
          agents: [
            {
              agentId: 'claude',
              metrics: metrics({ tokens: 300 }),
              coverage,
              shares: { tokens: 0.75, cost: null },
            },
            {
              agentId: 'pi',
              metrics: metrics({ tokens: null }),
              coverage,
              shares: { tokens: null, cost: null },
            },
            {
              agentId: null,
              metrics: metrics({ tokens: 100 }),
              coverage,
              shares: { tokens: 0.25, cost: null },
            },
          ],
        },
        days: [
          bucket(0, { tokens: 400 }, [
            ['claude', { tokens: 300 }],
            ['pi', { tokens: null, eventCount: 4 }],
            [null, { tokens: 100 }],
          ]),
        ],
      }),
      'tokens',
    );
    expect(shares).toEqual([
      { agentId: 'claude', share: 0.75, activeDays: null },
      { agentId: null, share: 0.25, activeDays: null },
      { agentId: 'pi', share: null, activeDays: null },
    ]);
  });

  it('reads full-period membership and shares rather than deriving them from calendar day sums', () => {
    const usd = (amountUsd: number) => ({
      amountUsd,
      currency: 'USD',
      source: 'provider',
      kind: 'reported' as const,
    });
    const shares = projectUsageAgentShares(
      calendar({
        days: [
          bucket(0, { tokens: 100, cost: usd(100) }, [
            ['claude', { tokens: 100, cost: usd(100) }],
          ]),
        ],
        periodSummary: {
          totals: metrics({ tokens: 400, cost: usd(40) }),
          leaders: leaders(),
          agents: [
            {
              agentId: 'claude',
              metrics: metrics({ tokens: 300, cost: usd(30) }),
              coverage,
              shares: { tokens: 0.75, cost: 0.75 },
            },
            {
              agentId: 'codex',
              metrics: metrics({ tokens: 100, cost: usd(10) }),
              coverage,
              shares: { tokens: 0.25, cost: 0.25 },
            },
          ],
        },
        agentActiveDays: [{ agentId: 'codex', days: 2, coverage: 'partial' }],
      }),
      'cost',
    );
    expect(shares).toEqual([
      { agentId: 'claude', share: 0.75, activeDays: null },
      { agentId: 'codex', share: 0.25, activeDays: 2 },
    ]);
  });

  it.each(['cost', 'tokens'] as const)(
    'does not infer a context-only method from an unavailable %s denominator',
    (metric) => {
      const value = calendar({
        periodSummary: {
          totals: metrics({ tokens: metric === 'tokens' ? 0 : 50 }),
          leaders: leaders(),
          agents: [
            {
              agentId: 'codex',
              metrics: metrics({ tokens: metric === 'tokens' ? 0 : 50 }),
              coverage,
              shares: { tokens: null, cost: null },
            },
          ],
        },
      });
      const rows = projectUsageAgentShares(value, metric, (status) =>
        status === 'complete_for_supplied_facts'
          ? { long: 'Measured', short: 'Measured' }
          : undefined,
      );
      expect(rows).toEqual([
        {
          agentId: 'codex',
          share: null,
          activeDays: null,
          coverage: { long: 'Measured', short: 'Measured' },
        },
      ]);
    },
  );

  it('keeps an eighth Agent and its only collaboration edge in the complete shared model', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
    });
    const slice = resolveUsagePageAggregation({
      queries: [query],
      howYouWork: [{ query, detail: { status: 'partial', facts: [] } }],
    }, bundledUsageModelPriceCatalog).results[0]!;
    // Use the canonical summary type; no rendering projection may truncate this membership.
    const model = projectUsageConstellationModel(
      {
        ...slice,
        howYouWork: {
          ...slice.howYouWork!,
          collaboration: {
            coverage: 'partial',
            unknownTimestampCount: 0,
            unknownSourceAgentCount: 0,
            unknownTargetAgentCount: 0,
            edges: [
              {
                sourceAgentId: 'a0',
                targetAgentId: 'a7',
                relation: 'run',
                count: 1,
              },
            ],
          },
        },
      },
      Array.from({ length: 8 }, (_, index) => ({
        agentId: `a${index}`,
        share: 1 / 8,
      })),
    );
    expect(model.nodes).toHaveLength(8);
    expect(model.edges).toEqual([
      { from: 'a0', to: 'a7', kind: 'run', count: 1 },
    ]);
  });

  it('does not sum Sessions or peak parallel across hours, which would double count', () => {
    const value = calendar({
      hours: [
        bucket(0, { busyMs: 600_000, sessions: 3, peakParallel: 3 }, [], {}, 9),
        bucket(7, { busyMs: 300_000, sessions: 2, peakParallel: 2 }, [], {}, 9),
      ],
      weekdayHourBuckets: [
        {
          weekday: 1,
          hour: 9,
          totals: metrics({ busyMs: 900_000, sessions: 4, peakParallel: 3 }),
          agents: [],
          leaders: leaders(),
        },
      ],
    });
    expect(projectUsageWeekHours(value, 'sessions')!.grid[0]![9]).toBe(4);
    expect(projectUsageWeekHours(value, 'peakParallel')!.grid[0]![9]).toBe(3);
    // Monday first; the canonical owner supplies each metric's actual reduction.
    expect(projectUsageWeekHours(value, 'busy')!.grid[0]![9]).toBe(900_000);
  });

  it('keeps a partial cost day out of the exact Personal records and Recap best day', () => {
    const cost = (amountUsd: number) => ({ amountUsd, currency: 'USD', kind: 'reported' as const, source: 'provider_reported' });
    const query = normalizeUsageQuery({ period: { startMs: START, endMs: START + 2 * DAY } });
    const slice = resolveUsagePageAggregation({ queries: [query], nowMs: START + 3 * DAY }, bundledUsageModelPriceCatalog).results[0]!;
    const days = [
      bucket(0, { cost: { ...cost(12), partial: true } }),
      bucket(1, { cost: cost(8) }),
    ];
    const observed = (days: UsageAgentCalendar['days']) => ({
      ...slice, howYouWork: { ...slice.howYouWork!, agentCalendar: calendar({ days }, { ...cost(20), partial: true }) },
    });
    expect(projectUsageRecordFacts(observed(days), 'cost', START + 3 * DAY)?.busiestDay)
      .toEqual({ date: days[1]!.date, value: 8 });
    expect(projectUsageRecordFacts(observed(days.slice(0, 1)), 'cost', START + 3 * DAY)?.busiestDay).toBeNull();
  });

  it('retains partial costs in hourly geometry and omits them from exact peak eligibility', () => {
    const cost = (amountUsd: number) => ({ amountUsd, currency: 'USD', kind: 'reported' as const, source: 'provider_reported' });
    const partial = { ...cost(2), partial: true as const };
    const hours = [
      { hour: 9, totals: metrics({ cost: partial }), agents: [], leaders: leaders() },
      { hour: 10, totals: metrics({ cost: cost(1.5) }), agents: [], leaders: leaders() },
    ];
    const value = calendar({
      weekdayHourBuckets: hours.map(hour => ({ weekday: 1, ...hour })),
      hourOfDayBuckets: hours,
    }, { ...cost(3.5), partial: true });
    const query = normalizeUsageQuery({});
    const slice = resolveUsagePageAggregation({ queries: [query] }, bundledUsageModelPriceCatalog).results[0]!;
    const week = projectUsageWeekHours(value, 'cost');
    expect(week).toMatchObject({ peakIneligibleCells: [[0, 9]] });
    expect(week?.grid[0]?.slice(9, 11)).toEqual([2, 1.5]);
    const daylight = projectUsageDaylight(value, 'cost', slice);
    expect(daylight).toMatchObject({ peakIneligibleHours: [9] });
    expect(daylight?.hours.slice(9, 11)).toEqual([2, 1.5]);
  });

  it('preserves unknown weekday cells instead of painting partial history as measured zero', () => {
    const value = calendar({
      coverage: { ...coverage, accounting: 'partial' },
      hours: [
        bucket(0, { tokens: 5 }, [], {}, 9),
        bucket(0, { tokens: null }, [], {}, 10),
      ],
      weekdayHourBuckets: [
        {
          weekday: 1,
          hour: 9,
          totals: metrics({ tokens: 5 }),
          agents: [],
          leaders: leaders(),
        },
        {
          weekday: 1,
          hour: 10,
          totals: metrics({ tokens: null }),
          agents: [],
          leaders: leaders(),
        },
      ],
    });
    const model = projectUsageWeekHours(value, 'tokens')!;
    expect(model.grid[0]![9]).toBe(5);
    expect(model.grid[0]![10]).toBeNull();
    expect(model.grid[0]![11]).toBeNull();
  });

  it('uses the canonical typical-hour Sessions and peak instead of summing weekday counts', () => {
    const slice = resolveUsagePageAggregation({
      queries: [
        normalizeUsageQuery({
          period: { startMs: START, endMs: START + 8 * DAY },
        }),
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const value = calendar({
      weekdayHourBuckets: [
        {
          weekday: 1,
          hour: 9,
          totals: metrics({ sessions: 3, peakParallel: 3 }),
          agents: [],
          leaders: leaders(),
        },
        {
          weekday: 2,
          hour: 9,
          totals: metrics({ sessions: 2, peakParallel: 2 }),
          agents: [],
          leaders: leaders(),
        },
      ],
      hourOfDayBuckets: [
        {
          hour: 9,
          totals: metrics({ sessions: 4, peakParallel: 3 }),
          agents: [],
          leaders: leaders(),
        },
      ],
    });
    expect(projectUsageDaylight(value, 'sessions', slice)!.hours[9]).toBe(4);
    expect(projectUsageDaylight(value, 'peakParallel', slice)!.hours[9]).toBe(
      3,
    );
    const partial = calendar({
      coverage: { ...coverage, accounting: 'partial' },
      weekdayHourBuckets: [
        {
          weekday: 1,
          hour: 9,
          totals: metrics({ tokens: 5 }),
          agents: [],
          leaders: leaders(),
        },
      ],
      hourOfDayBuckets: [
        {
          hour: 9,
          totals: metrics({ tokens: 5 }),
          agents: [],
          leaders: leaders(),
        },
      ],
    });
    expect(
      projectUsageDaylight(partial, 'tokens', slice)!.hours[10],
    ).toBeNull();
  });

  it('keeps the private busy-window share on the plotted observed Agent-time basis', () => {
    const query = normalizeUsageQuery({
      period: { startMs: START, endMs: START + DAY },
      includeActivity: true,
    });
    const hour = 3_600_000;
    const slice = resolveUsagePageAggregation({
      queries: [query],
      nightHours: { startHour: 0, endHour: 1 },
      howYouWork: [
        {
          query,
          detail: {
            status: 'partial',
            facts: [
              {
                workId: 'night-a',
                evidenceId: 'night-a',
                agentId: 'a',
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + hour,
              },
              {
                workId: 'night-b',
                evidenceId: 'night-b',
                agentId: 'b',
                machineId: null,
                kind: 'busy',
                startMs: START,
                endMs: START + hour,
              },
              {
                workId: 'day-a',
                evidenceId: 'day-a',
                agentId: 'a',
                machineId: null,
                kind: 'busy',
                startMs: START + 12 * hour,
                endMs: START + 13 * hour,
              },
            ],
          },
        },
      ],
    }, bundledUsageModelPriceCatalog).results[0]!;
    const model = projectUsageDaylight(
      slice.howYouWork!.agentCalendar!,
      'busy',
      slice,
    )!;
    expect(model.hours[0]).toBe(2 * hour);
    expect(model.hours[12]).toBe(hour);
    expect(model.night?.share).toBeCloseTo(2 / 3);
  });

  it.each([[100, null, null], [100, 0, 1], [0, 100, 0], [100, 100, 0.5]] as const)('preserves the busy-window share for hourly observations of %s and %s', (nightBusyMs, dayBusyMs, share) => {
    const value = calendar({
      coverage: { ...coverage, busy: 'partial' },
      hourOfDayBuckets: [
        { hour: 0, totals: metrics({ busyMs: nightBusyMs }), agents: [], leaders: leaders() },
        { hour: 1, totals: metrics({ busyMs: dayBusyMs }), agents: [], leaders: leaders() },
      ],
    });
    const slice = { howYouWork: { nightShift: { startHour: 0, endHour: 1 } } } as unknown as UsageQueryResultSlice;
    expect(projectUsageDaylight(value, 'busy', slice)!.night?.share).toBe(share);
  });

  it('draws collaboration within the contributing population and says when no summary exists', () => {
    const slice = (collaboration: unknown) =>
      ({ howYouWork: { collaboration } }) as unknown as UsageQueryResultSlice;
    const model = projectUsageConstellationModel(
      slice({
        coverage: 'partial',
        unknownTimestampCount: 0,
        unknownSourceAgentCount: 3,
        unknownTargetAgentCount: 0,
        edges: [
          {
            sourceAgentId: 'claude',
            targetAgentId: 'codex',
            relation: 'run',
            count: 5,
          },
          {
            sourceAgentId: 'claude',
            targetAgentId: 'codex',
            relation: 'review',
            count: 2,
          },
          {
            sourceAgentId: 'claude',
            targetAgentId: 'codex',
            relation: 'handoff',
            count: 9,
          },
          {
            sourceAgentId: null,
            targetAgentId: 'codex',
            relation: 'spawn',
            count: 1,
          },
          {
            sourceAgentId: 'claude',
            targetAgentId: 'no-contribution',
            relation: 'spawn',
            count: 1,
          },
        ],
      }),
      [{ agentId: 'claude', share: 0.6 }, { agentId: 'codex', share: 0.4 }],
    );
    expect(model.nodes.map(node => node.agentId)).toEqual(['claude', 'codex']);
    expect(model.edges).toEqual([
      { from: 'claude', to: 'codex', kind: 'run', count: 7 },
    ]);
    expect(model.unknownStarts).toBe(3);
    expect(
      projectUsageConstellationModel(slice(null), [
        { agentId: 'claude', share: 1 },
      ]).edges,
    ).toBeNull();
  });
});
