import { formatSeoNumber } from './seoIntlCache.js';
import { ENGLISH_WORDS, type SeoWords } from './words.js';
/**
 * The Speed tab's view model: three sources of Core Web Vitals kept apart (Real users from Happier Analytics, Chrome
 * users from CrUX, Lab runs from Local Chrome or PageSpeed Insights) on one time axis, and the lab run detail. A lab
 * run has no real taps, so it never reports INP: Total blocking time is the lab's stand-in (Plan 03 Speed contract).
 */
import {
  measured,
  unknown,
  formatCount,
  sourceName,
  sourceSetup,
  type SeoMeasure,
  type SeoOptional,
} from './sources.js';

export type SeoCwvMetric = 'lcp' | 'inp' | 'cls' | 'ttfb';
export type SeoLabMetric = 'lcp' | 'tbt' | 'cls' | 'fcp' | 'si' | 'ttfb';
export type SeoSpeedBand = 'good' | 'needsImprovement' | 'poor';

/** Good-up-to and poor-from thresholds at p75 (web.dev / Lighthouse scoring). Units: ms, CLS unitless. */
const THRESHOLDS: Readonly<
  Record<SeoCwvMetric | SeoLabMetric, readonly [number, number]>
> = {
  lcp: [2500, 4000],
  inp: [200, 500],
  cls: [0.1, 0.25],
  ttfb: [800, 1800],
  tbt: [200, 600],
  fcp: [1800, 3000],
  si: [3400, 5800],
};

export const METRIC_NAMES: Readonly<
  Record<SeoCwvMetric | SeoLabMetric, string>
> = {
  lcp: 'LCP',
  inp: 'INP',
  cls: 'CLS',
  ttfb: 'TTFB',
  tbt: 'TBT',
  fcp: 'FCP',
  si: 'SI',
};

export function speedBand(
  metric: SeoCwvMetric | SeoLabMetric,
  value: number,
): SeoSpeedBand {
  const [good, poor] = THRESHOLDS[metric];
  return value <= good ? 'good' : value > poor ? 'poor' : 'needsImprovement';
}

export const formatMilliseconds = (value: number, locale?: string): string => `${formatCount(value, locale)} ms`;

export function formatSpeed(
  metric: SeoCwvMetric | SeoLabMetric,
  value: number,
  locale?: string,
): string {
  if (metric === 'cls') return formatSeoNumber(value, locale, { min: 2, max: 2 });
  if (metric === 'inp' || metric === 'tbt' || value < 1000)
    return formatMilliseconds(value, locale);
  return `${formatSeoNumber(value / 1000, locale, value < 10_000 ? { min: 1, max: 2 } : { max: 1 })} s`;
}

const bandWords = (text: SeoWords['text']): Readonly<Record<SeoSpeedBand, string>> => ({
  good: text('plugins.seo.ui.good', 'Good'),
  needsImprovement: text('plugins.seo.ui.needsImprovement', 'Needs improvement'),
  poor: text('plugins.seo.ui.poor', 'Poor'),
});

/** The band word and its threshold in words: the value pill's tooltip, never a second line under the pill. */
export function bandTip(
  metric: SeoCwvMetric | SeoLabMetric,
  band: SeoSpeedBand,
  { text, locale }: SeoWords = ENGLISH_WORDS,
): string {
  const [good = '', poor = ''] = THRESHOLDS[metric].map((value) =>
    formatSpeed(metric, value, locale),
  );
  const range =
    band === 'good'
      ? text('plugins.seo.ui.p75AtOrUnder', 'p75 at or under {good}', { good })
      : band === 'poor'
        ? text('plugins.seo.ui.p75Over', 'p75 over {poor}', { poor })
        : text('plugins.seo.ui.p75BetweenAnd', 'p75 between {good} and {poor}', { good, poor });
  return `${bandWords(text)[band]} · ${range}`;
}

/** CrUX History periods and lab runs as `cwv/read` returns them. */
export type SeoCwvField = Readonly<{
  start: string;
  end: string;
  lcp: number | null;
  inp: number | null;
  cls: number | null;
  ttfb: number | null;
}>;
export type SeoLabRun = Readonly<{
  id: string;
  url: string;
  source: 'psi' | 'local';
  strategy: string;
  deployId: string | null;
  /** The deploy's commit when the run was linked to one. */
  commitSha?: string | null;
  observedAt: number;
  metrics: Readonly<
    Partial<Record<SeoLabMetric, number | null>> & { score?: number | null }
  >;
  lcpElement?: string | null;
  diagnostics?: readonly Readonly<{ id: string; savingsMs: number }>[];
  diff?: Readonly<{
    previousDeployId: string | null;
    previousRunId: string;
    metrics: Readonly<Record<string, number | null>>;
  }> | null;
}>;
export type SeoCwvRead = Readonly<{
  field: readonly SeoCwvField[];
  lab: readonly SeoLabRun[];
}>;
/** Happier Analytics `events/web-vitals` rows (Telemetry owns the p75 over settled samples). */
export type SeoRumRow = Readonly<{
  at: number;
  metric: 'LCP' | 'INP' | 'CLS' | 'TTFB' | 'FCP';
  p75: number;
  samples: number;
}>;

export type SeoSpeedFact = Readonly<{
  icon: 'refresh' | 'globe' | 'waiting' | 'pulse';
  text: string;
}>;
export type SeoSpeedPoint = Readonly<{ at: number; value: number | null }>;
export type SeoSpeedLane = Readonly<{
  id: 'rum' | 'crux' | 'lab';
  title: string;
  source: string;
  /** What the lane plots for the chosen metric: the lab plots TBT where the others plot INP. */
  metric: SeoCwvMetric | SeoLabMetric;
  value: SeoMeasure;
  valueText: string;
  band: SeoSpeedBand | null;
  tip: string | null;
  facts: readonly SeoSpeedFact[];
  points: readonly SeoSpeedPoint[];
  /** A source that cannot answer keeps its lane and says why in place; the other lanes are untouched. */
  unavailable: Readonly<{ line: string; action: string }> | null;
  /** The lane's on-demand pull while it has data (Chrome users: a fresh CrUX read); null when it has none. */
  refresh: string | null;
  running: Readonly<{ run: number; of: number }> | null;
}>;

const DAY = 86_400_000;
const RUM_METRIC = {
  lcp: 'LCP',
  inp: 'INP',
  cls: 'CLS',
  ttfb: 'TTFB',
} as const;
/** The lab's stand-in for each field metric: INP has none in a lab, so blocking time stands in. */
export const LAB_STAND_IN: Readonly<Record<SeoCwvMetric, SeoLabMetric>> = {
  lcp: 'lcp',
  inp: 'tbt',
  cls: 'cls',
  ttfb: 'ttfb',
};

function laneValue(metric: SeoCwvMetric | SeoLabMetric, value: SeoMeasure, words: SeoWords) {
  if (value.kind !== 'measured')
    return { valueText: '—', band: null, tip: null };
  const band = speedBand(metric, value.value);
  return {
    valueText: formatSpeed(metric, value.value, words.locale),
    band,
    tip: bandTip(metric, band, words),
  };
}

function ago(at: number, now: number, text: SeoWords['text']): string {
  const days = Math.floor((now - at) / DAY);
  if (days <= 0) return text('plugins.seo.ui.today', 'Today');
  if (days < 7) return days === 1 ? text('plugins.seo.ui.1DayAgo', '1 day ago') : text('plugins.seo.ui.daysAgo', '{count} days ago', { count: days });
  const weeks = Math.round(days / 7);
  return weeks === 1 ? text('plugins.seo.ui.1WeekBehind', '1 week behind') : text('plugins.seo.ui.weeksBehind', '{count} weeks behind', { count: weeks });
}

export function speedLanes(
  input: Readonly<{
    metric: SeoCwvMetric;
    rum: SeoOptional<readonly SeoRumRow[]>;
    cwv: SeoOptional<SeoCwvRead>;
    running: Readonly<{ run: number; of: number }> | null;
    now: number;
  }>,
  words: SeoWords = ENGLISH_WORDS,
): readonly SeoSpeedLane[] {
  const { metric, now } = input;
  const { text, locale } = words;
  const setup = sourceSetup(text);
  const rumRows =
    input.rum.kind === 'ready'
      ? input.rum.value
          .filter((row) => row.metric === RUM_METRIC[metric])
          .sort((a, b) => a.at - b.at)
      : [];
  const rumLast = rumRows.at(-1);
  const rumValue =
    input.rum.kind === 'unavailable'
      ? unknown('analytics', input.rum.reason)
      : measured(rumLast?.p75, 'analytics');
  const samples = rumRows.reduce((total, row) => total + row.samples, 0);
  const rum: SeoSpeedLane = {
    id: 'rum',
    title: text('plugins.seo.ui.realUsers', 'Real users'),
    source: sourceName('analytics', text),
    metric,
    value: rumValue,
    ...laneValue(metric, rumValue, words),
    facts: [
      { icon: 'refresh', text: text('plugins.seo.ui.p75Daily', 'p75 · daily') },
      ...(samples
        ? [
            {
              icon: 'globe' as const,
              text: samples === 1
                ? text('plugins.seo.ui.visit', '{count} visit', { count: formatCount(samples, locale) })
                : text('plugins.seo.ui.visits', '{count} visits', { count: formatCount(samples, locale) }),
            },
          ]
        : []),
    ],
    points: rumRows.map((row) => ({ at: row.at, value: row.p75 })),
    unavailable:
      input.rum.kind === 'unavailable' ? setup.analytics : null,
    refresh: null,
    running: null,
  };

  const field =
    input.cwv.kind === 'ready'
      ? [...input.cwv.value.field].sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0))
      : [];
  const fieldLast = field.at(-1);
  const cruxValue =
    input.cwv.kind === 'unavailable'
      ? unknown('crux', input.cwv.reason)
      : measured(fieldLast?.[metric], 'crux');
  const crux: SeoSpeedLane = {
    id: 'crux',
    title: text('plugins.seo.ui.chromeUsers', 'Chrome users'),
    source: sourceName('crux', text),
    metric,
    value: cruxValue,
    ...laneValue(metric, cruxValue, words),
    facts: [
      { icon: 'refresh', text: text('plugins.seo.ui.28DayP75', '28-day p75') },
      ...(fieldLast
        ? [
            {
              icon: 'waiting' as const,
              text: ago(Date.parse(fieldLast.end), now, text),
            },
          ]
        : []),
    ],
    points: field.map((period) => ({
      at: Date.parse(period.end),
      value: period[metric],
    })),
    unavailable:
      input.cwv.kind === 'ready' && field.length === 0
        ? setup.crux
        : null,
    refresh: field.length ? setup.crux.action : null,
    running: null,
  };

  const labMetric = LAB_STAND_IN[metric];
  const runs =
    input.cwv.kind === 'ready'
      ? [...input.cwv.value.lab].sort((a, b) => a.observedAt - b.observedAt)
      : [];
  const labLast = runs.at(-1);
  const labValue = measured(
    labLast?.metrics[labMetric],
    labLast?.source === 'local' ? 'lab' : 'psi',
  );
  const lab: SeoSpeedLane = {
    id: 'lab',
    title: text('plugins.seo.ui.labRuns', 'Lab runs'),
    source: labLast?.source === 'psi' ? sourceName('psi', text) : sourceName('lab', text),
    metric: labMetric,
    value: labValue,
    ...laneValue(labMetric, labValue, words),
    facts: input.running
        ? [{
            icon: 'pulse',
            text: input.running.of > 1 ? text('plugins.seo.ui.runningNowRunOf', 'Running now · run {run} of {total}', { run: input.running.run, total: input.running.of }) : text('plugins.seo.ui.runningNow', 'Running now'),
          }]
        : labLast ? [
            { icon: 'pulse', text: labMetric === 'tbt' ? text('plugins.seo.ui.blockingTimeStandsInFor', 'Blocking time stands in for INP') : labRunLabel(labLast.source, words) },
            { icon: 'waiting', text: ago(labLast.observedAt, now, text) },
          ] : [],
    points: runs.filter((run) => run.source === labLast?.source).map((run) => ({
      at: run.observedAt,
      value: run.metrics[labMetric] ?? null,
    })),
    unavailable: null,
    refresh: null,
    running: input.running,
  };
  return [rum, crux, lab];
}

export type SeoLabFact = Readonly<{
  metric: SeoLabMetric;
  label: string;
  value: string;
  band: SeoSpeedBand | null;
}>;

const LAB_GRID: readonly SeoLabMetric[] = [
  'lcp',
  'tbt',
  'cls',
  'fcp',
  'si',
  'ttfb',
];
const labLabels = (text: SeoWords['text']): Readonly<Record<SeoLabMetric, string>> => ({
  lcp: text('plugins.seo.ui.largestContentfulPaint', 'Largest contentful paint'),
  tbt: text('plugins.seo.ui.totalBlockingTime', 'Total blocking time'),
  cls: text('plugins.seo.ui.cumulativeLayoutShift', 'Cumulative layout shift'),
  fcp: text('plugins.seo.ui.firstContentfulPaint', 'First contentful paint'),
  si: text('plugins.seo.ui.speedIndex', 'Speed index'),
  ttfb: text('plugins.seo.ui.timeToFirstByte', 'Time to first byte'),
});

/** The lab grid: LCP, TBT, CLS, FCP, SI, TTFB. There is deliberately no INP cell; a metric the run lacks reads a dash. */
export function labFacts(run: SeoLabRun, { text, locale }: SeoWords = ENGLISH_WORDS): readonly SeoLabFact[] {
  const labels = labLabels(text);
  return LAB_GRID.map((metric) => {
    const value = run.metrics[metric];
    return typeof value === 'number'
      ? {
          metric,
          label: labels[metric],
          value: formatSpeed(metric, value, locale),
          band: speedBand(metric, value),
        }
      : { metric, label: labels[metric], value: '—', band: null };
  });
}

/** How many passes a run is: Local Chrome keeps the median of three, PageSpeed Insights runs once. */
export const labRunLabel = (source: SeoLabRun['source'], { text }: SeoWords = ENGLISH_WORDS) =>
  source === 'psi' ? text('plugins.seo.ui.1PagespeedRun', '1 PageSpeed run') : text('plugins.seo.ui.3RunMedian', '3-run median');

/** The run row's one comparison: how blocking time moved since the run before this deploy; null without one. */
export function labDeployDelta(
  run: SeoLabRun,
  { text, locale }: SeoWords = ENGLISH_WORDS,
): Readonly<{ text: string; worse: boolean }> | null {
  const delta = run.diff?.metrics.tbt;
  if (typeof delta !== 'number') return null;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
  return {
    text: text('plugins.seo.ui.sinceLastDeploy', '{change} since last deploy', { change: `${sign}${formatSpeed('tbt', Math.abs(delta), locale)}` }),
    worse: delta > 0,
  };
}

export const labInpNote = (text: SeoWords['text']) =>
  text('plugins.seo.ui.aLabRunHasNo', "A lab run has no real taps, so it can't measure INP. Total blocking time is the lab's stand-in. INP comes from real users.");

export type SeoLabDiffRow = Readonly<{
  metric: SeoLabMetric;
  label: string;
  before: string;
  after: string;
  worse: boolean;
}>;

/** Since the last deploy: each lab metric both runs measured. Worse is higher for every lab metric. */
export function labDiffRows(run: SeoLabRun, { text, locale }: SeoWords = ENGLISH_WORDS): readonly SeoLabDiffRow[] {
  const diff = run.diff;
  const labels = labLabels(text);
  if (!diff) return [];
  return LAB_GRID.flatMap((metric) => {
    const after = run.metrics[metric];
    const delta = diff.metrics[metric];
    if (typeof after !== 'number' || typeof delta !== 'number') return [];
    return [
      {
        metric,
        label: labels[metric],
        before: formatSpeed(metric, after - delta, locale),
        after: formatSpeed(metric, after, locale),
        worse: delta > 0,
      },
    ];
  });
}
