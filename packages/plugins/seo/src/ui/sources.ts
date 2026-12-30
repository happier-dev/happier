import { formatSeoNumber } from './seoIntlCache.js';
import { ENGLISH_WORDS, type SeoWords } from './words.js';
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

/** Products keep their name; only the browser on the reader's own computer is described in their words. */
export const sourceName = (source: SeoSourceId, text: SeoWords['text']): string =>
  source === 'lab' ? text('plugins.seo.ui.localChrome', 'Local Chrome') : SOURCE_NAMES[source];

/** What a person can do about a missing source, said once where the number would be. */
export const sourceSetup = (text: SeoWords['text']): Readonly<
  Record<SeoSourceId, Readonly<{ line: string; action: string }>>
> => ({
  analytics: {
    line: text('plugins.seo.ui.happierAnalyticsIsntOnThis', "Happier Analytics isn't on this site, so visits and sign-ups can't be counted."),
    action: text('plugins.seo.ui.addAnalyticsWithAgent', 'Add Analytics with agent'),
  },
  crux: {
    line: text('plugins.seo.ui.noChromeFieldDataHere', 'No Chrome field data here yet. Refresh to check CrUX for the latest 28 days.'),
    action: text('plugins.seo.ui.refreshChromeData', 'Refresh Chrome data'),
  },
  lab: {
    line: text('plugins.seo.ui.couldNotPrepareChromeOnThisMachine', 'Happier could not prepare Chrome on this Machine.'),
    action: text('plugins.seo.ui.runWithPagespeedInsights', 'Run with PageSpeed Insights'),
  },
  psi: {
    line: text('plugins.seo.ui.pagespeedInsightsMeasuresPublicPages', 'PageSpeed Insights measures public pages only.'),
    action: text('plugins.seo.ui.runOnLocalChrome', 'Run on Local Chrome'),
  },
  gsc: {
    line: text('plugins.seo.ui.positionsAndClicksFromGoogle', 'Positions and clicks from Google appear once Search Console is connected.'),
    action: text('plugins.seo.ui.connect', 'Connect'),
  },
  bing: {
    line: text('plugins.seo.ui.bingColumnsShowADash', 'Bing columns show a dash until Bing Webmaster is connected, never 0.'),
    action: text('plugins.seo.ui.connect', 'Connect'),
  },
  dataforseo: {
    line: text('plugins.seo.ui.volumeDifficultyAndKeywordIdeas', 'Volume, difficulty and keyword ideas need your DataForSEO account. Search Console still works.'),
    action: text('plugins.seo.ui.connect', 'Connect'),
  },
  design: {
    line: text('plugins.seo.ui.happierDesignIsntInstalledSo', "Happier Design isn't installed, so the share-image fix asks for a 1200 x 630 upload instead."),
    action: text('plugins.seo.ui.uploadImage', 'Upload image'),
  },
  social: {
    line: text('plugins.seo.ui.socialIsNotInstalledSo', 'Social is not installed, so posts cannot be opened from here.'),
    action: text('plugins.seo.ui.addSocial', 'Add Social'),
  },
});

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
  { text, locale }: SeoWords = ENGLISH_WORDS,
): string {
  if (measure.kind === 'measured') return formatCount(measure.value, locale);
  if (measure.reason === 'notInstalled') return text('plugins.seo.ui.notMeasured', 'Not measured');
  if (measure.reason === 'notConnected') return text('plugins.seo.ui.connect', 'Connect');
  return '—';
}

/** Whether a count is said as one: "1 visit", not "1 visits". */
export const isOne = (measure: SeoMeasure): boolean => measure.kind === 'measured' && measure.value === 1;

export const formatCount = (value: number, locale?: string): string => formatSeoNumber(Math.round(value), locale);

/** A rate that only exists when both sides were measured and the base is not zero. */
export function rate(part: SeoMeasure, whole: SeoMeasure): SeoMeasure {
  if (part.kind !== 'measured') return part;
  if (whole.kind !== 'measured') return whole;
  return whole.value > 0
    ? { kind: 'measured', value: part.value / whole.value }
    : { kind: 'unknown', source: 'analytics', reason: 'noData' };
}

export const formatPercent = (value: number, locale?: string): string =>
  formatSeoNumber(value, locale, { min: 1, max: 1, percent: true });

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
