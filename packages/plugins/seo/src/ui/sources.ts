import { formatSeoNumber } from './seoIntlCache.js';
/**
 * Where each Growth number comes from, and how a number that cannot be read is said. One owner for every v2 surface:
 * a source that is missing, unconnected or has no samples yet is never drawn as 0 (Plan 03 degradation matrix).
 */

/** The sources a Growth number can come from. Each keeps its own name on screen; sources never blend. */
export type SeoSourceId =
  | 'analytics'
  | 'crux'
  | 'lab'
  | 'psi'
  | 'gsc'
  | 'bing'
  | 'dataforseo'
  | 'design'
  | 'social';

/** Why a number is not there. `notInstalled` is a plugin the person can add; `notConnected` a source to connect. */
export type SeoUnknownReason =
  | 'notInstalled'
  | 'notConnected'
  | 'noData'
  | 'failed';

export type SeoMeasure =
  | Readonly<{ kind: 'measured'; value: number }>
  | Readonly<{
      kind: 'unknown';
      source: SeoSourceId;
      reason: SeoUnknownReason;
    }>;

export const SOURCE_NAMES: Readonly<Record<SeoSourceId, string>> = {
  analytics: 'Happier Analytics',
  crux: 'CrUX',
  lab: 'Local Chrome',
  psi: 'PageSpeed Insights',
  gsc: 'Search Console',
  bing: 'Bing Webmaster',
  dataforseo: 'DataForSEO',
  design: 'Happier Design',
  social: 'Social',
};

/** What a person can do about a missing source, said once where the number would be. */
export const SOURCE_SETUP: Readonly<
  Record<SeoSourceId, Readonly<{ line: string; action: string }>>
> = {
  analytics: {
    line: "Happier Analytics isn't on this site, so visits and sign-ups can't be counted.",
    action: 'Add Analytics with agent',
  },
  crux: {
    line: 'No Chrome field data here yet. Refresh to check CrUX for the latest 28 days.',
    action: 'Refresh Chrome data',
  },
  lab: {
    line: 'Install Chrome or Chromium on this Machine to measure with Local Chrome.',
    action: 'Run with PageSpeed Insights',
  },
  psi: {
    line: 'PageSpeed Insights measures public pages only.',
    action: 'Run on Local Chrome',
  },
  gsc: {
    line: 'Positions and clicks from Google appear once Search Console is connected.',
    action: 'Connect',
  },
  bing: {
    line: 'Bing columns show a dash until Bing Webmaster is connected, never 0.',
    action: 'Connect',
  },
  dataforseo: {
    line: 'Volume, difficulty and keyword ideas need your DataForSEO account. Search Console still works.',
    action: 'Connect',
  },
  design: {
    line: "Happier Design isn't installed, so the share-image fix asks for a 1200 x 630 upload instead.",
    action: 'Upload image',
  },
  social: {
    line: 'Social is not installed, so posts cannot be opened from here.',
    action: 'Add Social',
  },
};

export const measured = (
  value: number | null | undefined,
  source: SeoSourceId,
): SeoMeasure =>
  typeof value === 'number' && Number.isFinite(value)
    ? { kind: 'measured', value }
    : { kind: 'unknown', source, reason: 'noData' };

export const unknown = (
  source: SeoSourceId,
  reason: SeoUnknownReason,
): SeoMeasure => ({ kind: 'unknown', source, reason });

/**
 * The words for one measure. A measured zero is "0"; anything unknown is a dash, "Not measured" (a missing plugin) or
 * "Connect" (an unconnected source). There is no path from unknown to a numeral.
 */
export function measureText(
  measure: SeoMeasure,
  format: (value: number) => string = formatCount,
): string {
  if (measure.kind === 'measured') return format(measure.value);
  if (measure.reason === 'notInstalled') return 'Not measured';
  if (measure.reason === 'notConnected') return 'Connect';
  return '—';
}

export function formatCount(value: number): string {
  return formatSeoNumber(Math.round(value));
}

/** A rate that only exists when both sides were measured and the base is not zero. */
export function rate(part: SeoMeasure, whole: SeoMeasure): SeoMeasure {
  if (part.kind !== 'measured') return part;
  if (whole.kind !== 'measured') return whole;
  return whole.value > 0
    ? { kind: 'measured', value: part.value / whole.value }
    : { kind: 'unknown', source: 'analytics', reason: 'noData' };
}

export const formatPercent = (value: number) => `${(value * 100).toFixed(1)}%`;

/**
 * An optional plugin's read either answers or says why it cannot. Runtime Action discovery reports an absent plugin
 * as `plugin_action_unavailable`; any other failure keeps its own cause.
 */
export type SeoOptional<T> =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; value: T }>
  | Readonly<{ kind: 'unavailable'; reason: SeoUnknownReason; code: string }>;

export function optionalFailure(
  error: unknown,
): Extract<SeoOptional<never>, { kind: 'unavailable' }> {
  const code =
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
      ? error.code
      : 'seo_source_read_failed';
  return {
    kind: 'unavailable',
    reason: code === 'plugin_action_unavailable' ? 'notInstalled' : 'failed',
    code,
  };
}
