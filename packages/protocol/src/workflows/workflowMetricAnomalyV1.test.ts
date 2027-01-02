import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import { metricAlertScenarios, metricAlertSeriesFixture } from '../../../tests/src/testkit/metricAlertSeriesFixture.js';
import { WorkflowAnomalyBacktestInputV1Schema } from './workflowAnomalyBacktestV1.js';
import {
  buildWorkflowMetricNoticeCurveV1, formatWorkflowMetricAlertPeriod, formatWorkflowMetricNotice,
  backtestMetricAnomaly, foldWorkflowMetricAlertObservations, readWorkflowMetricAlertSeries, deriveMetricSeriesRange, evaluateMetricAnomaly, evaluateWorkflowMetricSeries, planMetricAlertSeries,
} from './workflowMetricAnomalyV1';
import { AutomationObservationOnlyDraftV1Schema } from '../automations/automationWorkflowRecipeSchemaV2.js';

test.each([
  ['2026-12-29T00:00:00Z', '2026-12-30T00:00:00Z', 'period 2026-12-29'],
  ['2026-12-23T00:00:00Z', '2026-12-30T00:00:00Z', 'period ending 2026-12-30 00:00 UTC'],
  ['2026-12-30T01:00:00Z', '2026-12-30T04:00:00Z', 'period ending 2026-12-30 04:00 UTC'],
])('shares the period wording for %s through %s', (from, to, label) => {
  assert.equal(formatWorkflowMetricAlertPeriod(Date.parse(to), 13, Date.parse(from)), `${label}. Observed value: 13.`);
});

test.each([
  ['2026-04-21T00:00:00Z', '2026-04-22T00:00:00Z', '41 on Tuesday'],
  ['2026-04-20T00:00:00Z', '2026-04-27T00:00:00Z', '41 last week'],
  ['2026-04-13T00:00:00Z', '2026-04-20T00:00:00Z', '41 in the week of April 13'],
  ['2026-04-28T04:00:00Z', '2026-04-28T05:00:00Z', '41 at 05:00 UTC'],
  ['2026-04-28T04:45:00Z', '2026-04-28T05:00:00Z', '41 at 05:00 UTC'],
  [undefined, '2026-04-28T06:00:00Z', "It's 41"],
])('a threshold notice names the reading period from %s to %s', (from, to, opening) => {
  assert.equal(formatWorkflowMetricNotice({
    kind: 'threshold',
    latest: { value: '41', periodStart: from === undefined ? undefined : Date.parse(from), periodEnd: Date.parse(to) },
    threshold: { side: 'below', limit: '50' }, clock: 'utc', now: Date.parse('2026-04-28T06:00:00Z'),
  }).body, `${opening}. You wanted to know below 50.`);
});

test.each([
  ["It's 41. You wanted to know below 50.", '41 on Tuesday. You wanted to know below 50.'],
  ["It's 41. Call the warehouse.", "It's 41. Call the warehouse."],
])('the saved message %s is sent as %s', (body, expected) => {
  assert.equal(formatWorkflowMetricNotice({
    kind: 'threshold', saved: { title: 'Orders are below 50', body },
    latest: { value: '41', periodStart: Date.UTC(2026, 3, 21), periodEnd: Date.UTC(2026, 3, 22) },
    threshold: { side: 'below', limit: '50' }, clock: 'utc',
  }).body, expected);
});

test('a recovery and its earlier breach use the weekday of each period', () => {
  const tuesday = Date.UTC(2026, 3, 21);
  const wednesday = Date.UTC(2026, 3, 22);
  const thursday = Date.UTC(2026, 3, 23);
  assert.equal(formatWorkflowMetricNotice({
    kind: 'recovery',
    latest: { value: '240', periodStart: wednesday, periodEnd: thursday },
    earlier: [{ value: '1240', periodStart: tuesday, periodEnd: wednesday }], clock: 'utc',
  }).body, 'Back to 240 on Wednesday. It was 1240 on Tuesday.');
});

test('a second limit stands beside the reading it is about, before earlier ones', () => {
  const hour = (at: number) => ({ periodStart: Date.UTC(2026, 3, 21, at - 1), periodEnd: Date.UTC(2026, 3, 21, at) });
  assert.equal(formatWorkflowMetricNotice({
    kind: 'threshold', latest: { value: '25', ...hour(23) }, earlier: [{ value: '44', ...hour(22) }],
    threshold: { side: 'below', limit: '50' }, secondThreshold: { side: 'below', limit: '30' }, clock: 'utc',
  }).body, "25 at 23:00 UTC. You wanted to know below 50. It's also below 30. Also 44 at 22:00 UTC.");
});

test('a weekly notice dates the last three earlier readings by their starting days', () => {
  const end = Date.parse('2026-12-28T00:00:00Z');
  const week = 7 * 24 * 60 * 60 * 1_000;
  const earlier = Array.from({ length: 8 }, (_, i) => ({
    value: String(35 + i), periodStart: end - (8 - i) * week, periodEnd: end - (7 - i) * week,
  }));
  assert.deepEqual(formatWorkflowMetricNotice({
    name: 'Orders', kind: 'threshold', latest: { value: '41', periodEnd: end + week },
    earlier, threshold: { side: 'below', limit: '50' }, clock: 'utc', now: end + week,
  }), {
    title: 'Orders is below 50',
    body: "It's 41. You wanted to know below 50. Also 40 in the week of December 7, 41 in the week of December 14, 42 in the week of December 21 and 5 more.",
  });
});

test('a relative check captures recent readings through the reported point without a limit', () => {
  const hour = 3_600_000;
  const readings = Array.from({ length: 16 }, (_, index) => ({
    value: 30 + index, period: { from: index * hour, to: (index + 1) * hour },
  }));
  const curve = buildWorkflowMetricNoticeCurveV1(readings, 14 * hour);
  assert.ok(curve);
  assert.equal(curve.points.length, 12);
  assert.deepEqual(curve.points.at(0), { value: 32, periodStart: 2 * hour, periodEnd: 3 * hour });
  assert.deepEqual(curve.points[curve.pointIndex], { value: 43, periodStart: 13 * hour, periodEnd: 14 * hour });
  assert.equal('limit' in curve, false);
});

test('a computer labels same-day hours in its local time', () => {
  const localHour = (hour: number) => new Date(2026, 11, 30, hour).getTime();
  assert.equal(formatWorkflowMetricNotice({
    kind: 'recovery', saved: { title: 'Orders' }, latest: { value: '66', periodEnd: localHour(8) },
    earlier: [{ value: '44', periodEnd: localHour(7) }], clock: 'local',
  }).body, "It's 66. It was 44 at 07:00.");
});

test.each(metricAlertScenarios)('latest preview point for $name agrees with the live decision', scenario => {
  const { points, scheduledFor, completeTo, policy, expected, otherPolicyChecks } = metricAlertSeriesFixture(scenario);
  const previewRange = { from: scheduledFor - 30 * day, to: scheduledFor };
  assert.deepEqual(backtestMetricAnomaly(points, policy, previewRange).at(-1), {
    period: points.at(-1)!.period, evaluation: expected,
  });
  assert.deepEqual(evaluateMetricAnomaly(points, policy,
    scheduledFor === completeTo ? undefined : { from: completeTo, to: completeTo + scenario.duration }), expected);
  const series = { periods: points, provenance: { queryRef: {}, completeness: { complete: true } } };
  for (const { policy, kind } of otherPolicyChecks) {
    assert.deepEqual(backtestMetricAnomaly(points, policy, previewRange).at(-1)?.evaluation, { kind });
    assert.deepEqual(evaluateWorkflowMetricSeries(series, policy), { evaluation: { kind }, periodTo: completeTo });
  }
});

test('supplied samples older than the existing deciding span cannot change the result', () => {
  const { points, policy, completeTo } = metricAlertSeriesFixture(metricAlertScenarios[0]);
  const sparse = [...points.slice(0, 5).map(({ period, value }) =>
    ({ period: { from: period.from - 10 * day, to: period.to - 10 * day }, value })), ...points.slice(-5)];
  const expected = { kind: 'insufficient_history', comparableSamples: 4 };
  assert.deepEqual(evaluateMetricAnomaly(sparse, policy), expected);
  assert.deepEqual(backtestMetricAnomaly(sparse, policy, { from: completeTo - day, to: completeTo }).at(-1)?.evaluation, expected);
});

const day = 86_400_000;
const periods = (values) => values.map((value, index) => ({ period: { from: index * day, to: (index + 1) * day }, value }));
const policy = { robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none' };

test('MAD anomaly requires six complete comparable baselines and both change floors', () => {
  assert.equal(evaluateMetricAnomaly(periods([10, 11, 9, 10, 11, 9, 40]), policy).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly(periods([10, 11, 9, 10, 11, 40]), policy).kind, 'insufficient_history');
  assert.equal(evaluateMetricAnomaly(periods([10, 11, 9, 10, 11, 9, 12]), policy).kind, 'normal');
});

test('MAD zero requires a nonzero deviation passing both change floors', () => {
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 20]), policy).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 20]), policy).score, 'infinite');
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 10]), policy).kind, 'normal');
});

test('incomplete current period is skipped and weekday history is compared separately', () => {
  const weekly = periods(Array.from({ length: 29 }, (_, index) => index % 7 === 0 ? 10 : 100));
  weekly.push({ period: { from: 29 * day, to: 30 * day }, value: 500 });
  assert.equal(evaluateMetricAnomaly(weekly, { ...policy, seasonality: 'weekday' }).kind, 'insufficient_history');
  assert.equal(evaluateMetricAnomaly([], policy,
    { from: 7 * day, to: 8 * day }).kind, 'incomplete');
});

test('a trailing partial period does not hide the latest complete observation', () => {
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 40]), policy,
    { from: 7 * day, to: 8 * day }).kind, 'anomaly');
});

test('hosted threshold rules compare the latest complete period and preview without a baseline', async () => {
  const threshold = { kind: 'threshold', direction: 'above', threshold: 10, seasonality: 'none' } as const;
  const draft = AutomationObservationOnlyDraftV1Schema.parse({ kind: 'observationOnly', hostedDataViewAlert: {
    destination: {}, condition: { ...threshold, cooldownMs: day,
      series: { kind: 'result', producer: { blockId: 'data-view' }, path: [] } },
  } });
  const input = WorkflowAnomalyBacktestInputV1Schema.parse({ ...threshold, viewRef: {}, previewTo: 3 * day, granularity: 'day' });
  const condition = draft.hostedDataViewAlert!.condition;
  assert.equal(evaluateMetricAnomaly(periods([11]), condition).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly(periods([10]), condition).kind, 'normal');
  assert.equal(evaluateMetricAnomaly(periods([9]), { ...threshold, direction: 'below' }).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly([], condition, { from: 0, to: day }).kind, 'incomplete');
  assert.deepEqual(backtestMetricAnomaly(periods([11, 10, 9]), input, { from: day, to: 3 * day })
    .map(point => point.evaluation.kind), ['normal', 'normal']);
});

test('backtest previews each complete period against prior data only', async () => {
  const { backtestMetricAnomaly } = await import('./workflowMetricAnomalyV1');
  const preview = backtestMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 40, 10]), policy, { from: 0, to: 8 * day });
  assert.equal(preview[5].evaluation.kind, 'insufficient_history');
  assert.equal(preview[6].evaluation.kind, 'anomaly');
  assert.equal(preview[7].evaluation.kind, 'normal');
});

test('user-supplied robust-score threshold controls the same observation', () => {
  const series = periods([10, 11, 9, 10, 11, 9, 30]);
  assert.equal(evaluateMetricAnomaly(series, { ...policy, robustScoreThreshold: 2 }).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly(series, { ...policy, robustScoreThreshold: 20 }).kind, 'normal');
});

test('30-day preview uses earlier supplied lookback without showing it as preview output', async () => {
  const { backtestMetricAnomaly } = await import('./workflowMetricAnomalyV1');
  const preview = backtestMetricAnomaly(periods(Array(40).fill(10)), policy, { from: 10 * day, to: 40 * day });
  assert.equal(preview.length, 30);
  assert.equal(preview[0].period.from, 10 * day);
  assert.equal(preview[0].evaluation.kind, 'normal');
});

test('series request covers six seasonal comparisons for the earliest preview period', async () => {
  const { deriveMetricSeriesRange } = await import('./workflowMetricAnomalyV1');
  const anchor = 80 * day;
  assert.deepEqual(deriveMetricSeriesRange(anchor, 'day', 'weekday'), {
    from: (80 - 30 - 42) * day, to: anchor,
  });
  assert.deepEqual(deriveMetricSeriesRange(anchor, 'week', 'none'), {
    from: (74 - 30 - 42) * day, to: anchor,
  });
  assert.deepEqual(deriveMetricSeriesRange(anchor, 'hour', 'hour'), {
    from: (80 - 30) * day - 6 * day, to: anchor,
  });
});

test.each([23, 23.5])('a %s-hour alert compares six repeated UTC hours in preview and hosted evaluation', hours => {
  const hour = 3_600_000;
  const duration = hours * hour;
  const previewTo = 200 * duration;
  const input = WorkflowAnomalyBacktestInputV1Schema.parse({
    ...policy, viewRef: {}, previewTo, granularity: duration, seasonality: 'hour',
  });
  const points = Array.from({ length: 160 }, (_, index) => {
    const from = previewTo - (160 - index) * duration;
    return { period: { from, to: from + duration }, value: index === 159 ? 20 : 1 };
  });
  const previewRange = { from: previewTo - 30 * day, to: previewTo };
  const expected = { kind: 'anomaly', score: 'infinite', comparableSamples: 6 };
  const readRange = deriveMetricSeriesRange(input.previewTo, input.granularity, input.seasonality);
  const previewPoints = points.filter(({ period }) => period.from >= readRange.from);
  assert.deepEqual(backtestMetricAnomaly(previewPoints, input, previewRange).at(-1)?.evaluation, expected);

  const plan = planMetricAlertSeries(input.previewTo, input.granularity, input.seasonality, true);
  const selected = new Set(plan.periodStarts);
  const series = { periods: points.filter(({ period }) => selected.has(period.from)),
    provenance: { queryRef: {}, completeness: { complete: true } } };
  assert.deepEqual(evaluateWorkflowMetricSeries(series, input), { evaluation: expected, periodTo: previewTo });
});

test('a period slightly longer than an hour finds its six comparisons without reading a year', () => {
  const duration = 61 * 60_000;
  const { range, periodStarts } = planMetricAlertSeries(9000 * duration, duration, 'hour', true);
  assert.ok((periodStarts?.length ?? 0) > 6);
  assert.ok(range.to - deriveMetricSeriesRange(range.to, duration, 'hour').from < 45 * day);
});

test.each([30, 31])('an alert on a %s-day period can still use six prior complete periods', days => {
  const duration = days * day;
  const points = Array.from({ length: 8 }, (_, index) => {
    const from = (index + 2) * duration;
    return { period: { from, to: from + duration }, value: index < 6 ? 10 : 30 };
  });
  for (const { period: { to } } of points.slice(-2)) {
    const plan = planMetricAlertSeries(to, duration, 'none', true);
    const selected = new Set(plan.periodStarts);
    const source = points.filter(({ period }) => period.to <= to);
    const range = deriveMetricSeriesRange(to, duration, 'none');
    const expected = { kind: 'anomaly', score: 'infinite', comparableSamples: 6 };
    assert.deepEqual({
      hosted: evaluateMetricAnomaly(source.filter(({ period }) => selected.has(period.from)), policy),
      machine: evaluateMetricAnomaly(source.filter(({ period }) => period.from >= range.from), policy),
      supplied: evaluateMetricAnomaly(source, policy),
    }, { hosted: expected, machine: expected, supplied: expected });
  }
});

test('a native five-minute backtest uses the source bucket for its six comparison slots', async () => {
  const { deriveMetricSeriesRange } = await import('./workflowMetricAnomalyV1');
  const bucketMs = 5 * 60_000;
  const previewTo = 80 * day;
  const input = WorkflowAnomalyBacktestInputV1Schema.parse({ ...policy, viewRef: {}, previewTo, granularity: bucketMs });
  assert.deepEqual(deriveMetricSeriesRange(input.previewTo, input.granularity, input.seasonality), {
    from: previewTo - 30 * day - 6 * bucketMs, to: previewTo,
  });
});

test('a slowly drifting period previews a full recorded history without searching its slots again per row', async () => {
  const { deriveMetricSeriesRange } = await import('./workflowMetricAnomalyV1');
  const duration = day + 1_000;
  const to = Math.floor(Date.UTC(2026, 11, 29) / duration) * duration;
  const range = deriveMetricSeriesRange(to, duration, 'hour');
  assert.equal(range.from, 0);
  const rows = Array.from({ length: Math.floor(to / duration) }, (_, index) => ({
    period: { from: index * duration, to: (index + 1) * duration }, value: index % 43,
  }));
  const input = { ...policy, seasonality: 'hour' as const };
  const previewRange = { from: to - 30 * day, to };
  const started = performance.now();
  const preview = backtestMetricAnomaly(rows, input, previewRange);
  // Searching once per row takes about a minute here; once per call takes milliseconds.
  assert.ok(performance.now() - started < 5_000);
  assert.deepEqual(preview, backtestMetricAnomaly(rows.slice(-64), input, previewRange));
  assert.deepEqual(preview.at(-1)?.evaluation, evaluateMetricAnomaly(rows, input));
});

for (const { name, consecutiveReadings, values, starts } of [
  { name: 'investigates on the second daily breach only', consecutiveReadings: 2,
    values: [80, 44, 42, 41], starts: [undefined, undefined, 3 * day, undefined] },
  { name: 'resets the streak after a good day', consecutiveReadings: 2,
    values: [80, 44, 80, 42], starts: [undefined, undefined, undefined, undefined] },
  { name: 'skips an investigation when the first reading crosses immediately', consecutiveReadings: 1,
    values: [44], starts: [undefined] },
  { name: 'investigates when the first two readings form a streak', consecutiveReadings: 2,
    values: [44, 42], starts: [undefined, 2 * day] },
]) {
  test(`a Home check ${name}`, () => {
    const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 50,
      consecutiveReadings, cooldownMs: day } as const;
    const periods = values.map((value, i) => ({ period: { from: i * day, to: (i + 1) * day }, value }));
    let prior: Parameters<typeof readWorkflowMetricAlertSeries>[0]['prior'] = null;
    const investigationPeriods = periods.map(({ period }, i) => {
      const input = {
        series: { periods: periods.slice(0, i + 1), missingPeriods: [],
          provenance: { queryRef: {}, completeness: { complete: true } } },
        condition, now: period.to, prior,
      };
      const look = foldWorkflowMetricAlertObservations(readWorkflowMetricAlertSeries(input), input);
      assert.notEqual(look.kind, 'skip');
      const observation = look.availability?.state ?? look.state;
      assert.equal(observation?.lastObservedPeriodTo, period.to);
      prior = observation ?? null;
      return look.investigation.crossing?.period.to;
    });
    assert.deepEqual(investigationPeriods, starts);
  });
}

test('a later cooldown or recovery reading leads the notice from one look', () => {
  const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 50,
    consecutiveReadings: 1, cooldownMs: day } as const;
  const values = [80, 44, 42, 66];
  const periods = values.map((value, i) => ({ period: { from: i * day, to: (i + 1) * day }, value }));
  const input = (count: number, prior: Parameters<typeof readWorkflowMetricAlertSeries>[0]['prior']) =>
    ({ series: { periods: periods.slice(0, count), missingPeriods: [],
      provenance: { queryRef: {}, completeness: { complete: true } } }, condition, now: count * day, prior });
  const firstLook = readWorkflowMetricAlertSeries(input(1, null))[0]?.decision;
  const freshBad = input(2, null);
  const firstBadLook = foldWorkflowMetricAlertObservations(readWorkflowMetricAlertSeries(freshBad), freshBad);
  assert.equal(firstBadLook.kind, 'deliver');
  assert.equal(firstBadLook.investigation.crossing, undefined);
  assert.equal(firstLook?.kind, 'recovery');
  for (const [count, kind, value, earlier] of [
    [3, 'breach', 42, [44]], [4, 'recovery', 66, [44, 42]],
  ] as const) {
    const look = input(count, firstLook.state);
    const result = foldWorkflowMetricAlertObservations(readWorkflowMetricAlertSeries(look), look);
    assert.equal(result.investigation.crossing?.period.to, kind === 'breach' ? 2 * day : undefined);
    assert.equal(result.kind, 'deliver');
    assert.deepEqual('crossings' in result ? result.crossings : undefined, [2 * day]);
    assert.deepEqual(result.latestReading, { kind, value, periodFrom: (count - 1) * day, periodTo: count * day });
    assert.deepEqual(result.earlierReadings.map(reading => reading.value), earlier);
  }
});

test.each([
  { values: [44, 25], notice: [25, 3], crossings: [2], investigation: 2, position: 'after a crossing' },
  { values: [44, 42], notice: [44, 2], crossings: [2], investigation: 2, position: 'without a severe breach' },
  { values: [25, 44], notice: [25, 2], crossings: [2], investigation: 2, position: 'at a crossing' },
  { values: [44, 42, 25], previouslyTold: true, notice: [25, 4], crossings: [], position: 'in a later look' },
  { values: [44, 25, 42], notice: [25, 3], crossings: [2], investigation: 2, position: 'before an ordinary reading' },
  { values: [44, 25, 60], notice: [25, 3], crossings: [2], position: 'before recovery' },
  { values: [44, 25, 60], previouslyTold: true, notice: [25, 3], crossings: [], position: 'in a later look before recovery' },
  { values: [44, 25, 60, 42], notice: [42, 5], crossings: [2, 5], investigation: 5, position: 'before a new crossing' },
])('selects the notice reading $position and retains the crossing periods', ({
  values, previouslyTold, notice: [value, endDay], crossings, investigation,
}) => {
  const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 50,
    severeThreshold: 30, cooldownMs: day } as const;
  const periods = [80, ...values].map((value, i) => ({ period: { from: i * day, to: (i + 1) * day }, value }));
  function look(count: number, prior: Parameters<typeof readWorkflowMetricAlertSeries>[0]['prior']) {
    const input = {
      series: { periods: periods.slice(0, count), missingPeriods: [],
        provenance: { queryRef: {}, completeness: { complete: true } } },
      condition, prior, now: count * day, includeLimit: true,
    };
    return foldWorkflowMetricAlertObservations(readWorkflowMetricAlertSeries(input), input);
  }

  let prior = look(1, null).state ?? null;
  if (previouslyTold) {
    const previous = look(2, prior);
    assert.equal(previous.kind, 'deliver');
    assert.ok(previous.state);
    prior = { ...previous.state, lastDeliveredAt: 2 * day };
  }
  const result = look(periods.length, prior);
  assert.equal(result.kind, 'deliver');
  assert.deepEqual(result.crossings, crossings.map(end => end * day));
  const crossing = result.investigation.crossing;
  assert.equal(crossing?.period.to, investigation === undefined ? undefined : investigation * day);
  assert.equal(crossing?.value, investigation === undefined ? undefined : periods[investigation - 1]?.value);
  assert.equal(result.state.lastObservedPeriodTo, periods.at(-1)?.period.to);
  assert.equal(result.state.signal, values.at(-1) === 60 ? 'recovered' : 'active');
  assert.deepEqual(result.noticeReading, {
    kind: value === 25 ? 'severe' : 'breach', value, periodFrom: (endDay - 1) * day, periodTo: endDay * day,
    crossedLimit: value === 25 ? 30 : 50,
  });
  assert.equal(result.noticeCurvePeriodTo, (crossings.at(-1) ?? endDay) * day);
});

test('two completed crossings count in order when they arrive with a missing day', () => {
  const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 50,
    consecutiveReadings: 2, cooldownMs: day } as const;
  const points = [
    { period: { from: 0, to: day }, value: 80 },
    { period: { from: day, to: 2 * day }, value: 40 },
    { period: { from: 3 * day, to: 4 * day }, value: 45 },
  ];
  const missing = { from: 2 * day, to: 3 * day };
  const read = (periods: typeof points, prior: Parameters<typeof readWorkflowMetricAlertSeries>[0]['prior'] = null) =>
    readWorkflowMetricAlertSeries({ series: { periods, missingPeriods: [missing],
      provenance: { queryRef: {}, completeness: { complete: true } } }, condition, now: 4 * day, prior })
      .map(({ decision }) => decision);
  const [baseline] = read(points.slice(0, 1));
  assert.equal(baseline?.kind, 'recovery');
  const decisions = read(points, baseline.state);
  assert.deepEqual(decisions.map(({ kind }) => kind), ['skip', 'cooldown', 'deliver']);
  const delivered = decisions.at(-1);
  assert.equal(delivered?.kind, 'deliver');
  assert.equal(delivered.state.lastObservedPeriodTo, 4 * day);
  assert.deepEqual(read(points, delivered.state).map(({ kind }) => kind), ['skip']);
  const lateGood = { period: missing, value: 99 };
  assert.deepEqual(read([...points.slice(0, 2), lateGood, points[2]!], delivered.state).map(({ kind }) => kind), ['skip']);
  const monday = read(points.slice(0, 2), baseline.state).at(-1);
  assert.equal(monday?.kind, 'cooldown');
  assert.equal(read(points, monday.state).at(-1)?.kind, 'deliver');
  const onTimeGood = { ...points[2]!, value: 95 };
  assert.equal(read([...points.slice(0, 2), onTimeGood], monday.state).at(-1)?.kind, 'recovery');
});

test('requires complete latest coverage for an ordered selected reading and still previews completed points', () => {
  const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 50,
    consecutiveReadings: 1, cooldownMs: day } as const;
  const next = { from: day, to: 2 * day };
  const series = { periods: [{ period: { from: 0, to: day }, value: 40 }],
    provenance: { queryRef: {}, completeness: { complete: true } } };
  const input = { condition, now: 2 * day, prior: null, requireCompleteLatest: true };
  for (const gap of [{ missingPeriods: [next] }, { truncatedTail: next }]) {
    const withGap = { ...series, ...gap };
    assert.deepEqual(readWorkflowMetricAlertSeries({ ...input, series: withGap }), []);
    const preview = readWorkflowMetricAlertSeries({ ...input, series: withGap, previewRange: { from: 0, to: 2 * day } });
    assert.equal(preview.at(-1)?.decision.kind, 'deliver');
  }
  const open = readWorkflowMetricAlertSeries({ ...input, series: { ...series, incompleteCurrentPeriod: next } });
  assert.equal(open.at(-1)?.decision.kind, 'deliver');
});
