import type { DatabaseCaptureEndpointV1, DatabaseCaptureSummaryV1 } from '@happier-dev/plugin-sdk/database';

/** Older pages remain contiguous while their original head overlaps the live head. */
export function mergeCaptureHistory<Item>(
  newest: readonly Item[],
  anchor: readonly Item[],
  older: readonly Item[],
  keyOf: (item: Item) => string,
): readonly Item[] | null {
  const seen = new Set(newest.map(keyOf));
  if (!anchor.some(item => seen.has(keyOf(item)))) return null;
  const items = [...newest];
  for (const item of [...anchor, ...older]) {
    const key = keyOf(item);
    if (!seen.has(key)) {
      seen.add(key);
      items.push(item);
    }
  }
  return items;
}

/** One route's observed window: requests, errors and time, as the capture store counted them (D27 #9). */
export type CaptureEndpointView = Readonly<{
  endpoint: DatabaseCaptureEndpointV1;
  /** errorCount / requestCount; null when nothing was observed (never 0 % for unknown). */
  errorRate: number | null;
  meanMs: number | null;
  /** Share of request time spent waiting on the database. */
  databaseShare: number | null;
}>;

export function projectCaptureEndpoints(
  items: readonly DatabaseCaptureEndpointV1[],
): readonly CaptureEndpointView[] {
  return (
    items
      .map((endpoint) => ({
        endpoint,
        errorRate:
          endpoint.requestCount > 0
            ? endpoint.errorCount / endpoint.requestCount
            : null,
        meanMs:
          endpoint.requestCount > 0
            ? endpoint.totalDurationMs / endpoint.requestCount
            : null,
        databaseShare:
          endpoint.totalDurationMs > 0
            ? Math.min(1, endpoint.databaseTimeMs / endpoint.totalDurationMs)
            : null,
      }))
      // Failing routes lead; then where the time goes.
      .sort(
        (a, b) =>
          Number(b.endpoint.errorCount > 0) -
            Number(a.endpoint.errorCount > 0) ||
          b.endpoint.totalDurationMs - a.endpoint.totalDurationMs,
      )
  );
}

/** "POST /checkout" for a route row. */
export function captureEndpointTitle(
  endpoint: DatabaseCaptureEndpointV1,
): string {
  return `${endpoint.method} ${endpoint.route}`;
}

/** OpenTelemetry severity number ranges, named as the log record states its level. */
export function captureSeverityWord(
  severity: number | null | undefined,
): string {
  if (severity === null || severity === undefined || severity <= 0)
    return 'log';
  if (severity <= 4) return 'trace';
  if (severity <= 8) return 'debug';
  if (severity <= 12) return 'info';
  if (severity <= 16) return 'warn';
  if (severity <= 20) return 'error';
  return 'fatal';
}

/** A log level's tone: an error reads as one, warn is amber, every other level stays quiet. */
export function captureSeverityTone(severity: number | null | undefined): 'danger' | 'warning' | 'secondary' {
  const word = captureSeverityWord(severity);
  return word === 'error' || word === 'fatal' ? 'danger' : word === 'warn' ? 'warning' : 'secondary';
}

const CAPTURE_CLOCK_FORMATTER_CACHE_MAX = 32;
const captureClockFormatters = new Map<string, Intl.DateTimeFormat>();

function getCaptureClockFormatter(locale: string): Intl.DateTimeFormat {
  let formatter = captureClockFormatters.get(locale);
  if (formatter) return formatter;
  formatter = new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  });
  if (captureClockFormatters.size >= CAPTURE_CLOCK_FORMATTER_CACHE_MAX) {
    const oldest = captureClockFormatters.keys().next().value;
    if (oldest !== undefined) captureClockFormatters.delete(oldest);
  }
  captureClockFormatters.set(locale, formatter);
  return formatter;
}

/** A log line's own clock, to the millisecond, in the reader's locale. */
export function captureClockOf(locale: string, at: number): string {
  return getCaptureClockFormatter(locale).format(at);
}

/**
 * A request's route in its two parts (the quiet method, then the route in identifier type), as every capture surface
 * draws it: list rows, the request's title and its waterfall. A record with no route names itself by its label.
 */
export function requestRouteOf(
  summary: DatabaseCaptureSummaryV1,
): Readonly<{ method: string | null; route: string }> {
  return summary.endpointMethod && summary.endpointRoute
    ? { method: summary.endpointMethod, route: summary.endpointRoute }
    : { method: null, route: requestLabelOf(summary) };
}

export function requestLabelOf(summary: DatabaseCaptureSummaryV1): string {
  if (summary.endpointMethod && summary.endpointRoute)
    return `${summary.endpointMethod} ${summary.endpointRoute}`;
  return summary.kind === 'query' && summary.shape != null
    ? displayDatabaseStatementShape(summary.shape)
    : summary.shape ?? summary.kind;
}

const CAPTURE_SHARE_FORMATTER_CACHE_MAX = 64;
const captureShareFormatters = new Map<string, Intl.NumberFormat>();

function getCaptureShareFormatter(locale: string | undefined, maxFractionDigits: 0 | 1): Intl.NumberFormat {
  const key = `${locale ?? ''}\0${maxFractionDigits}`;
  let formatter = captureShareFormatters.get(key);
  if (formatter) return formatter;
  formatter = new Intl.NumberFormat(locale, {
    maximumFractionDigits: maxFractionDigits,
    minimumFractionDigits: 0,
  });
  if (captureShareFormatters.size >= CAPTURE_SHARE_FORMATTER_CACHE_MAX) {
    const oldest = captureShareFormatters.keys().next().value;
    if (oldest !== undefined) captureShareFormatters.delete(oldest);
  }
  captureShareFormatters.set(key, formatter);
  return formatter;
}

export function formatCaptureShare(value: number | null, locale?: string): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${getCaptureShareFormatter(locale, value < 0.1 ? 1 : 0).format(value * 100)}%`;
}

const TIGHT_BEFORE = new Set(['.', ',', ')', ']', ';', ':']);
const TIGHT_AFTER = new Set(['.', '(', '[', ':']);
const COMPOUND_COMPARISONS = new Set(['>=', '<=', '<>', '!=']);
/** Words a parenthesis keeps its space after ("in (?, ?)"); any other name before one is a call ("count(*)"). */
const SPACED_BEFORE_PAREN = new Set(['and', 'as', 'by', 'exists', 'from', 'in', 'into', 'join', 'not', 'on', 'or', 'over',
    'select', 'set', 'then', 'using', 'values', 'when', 'where', 'with', 'else', 'union', 'all', 'any', 'some', 'returning']);

/**
 * The person-facing text of a statement shape. The shape joins every lexical token with one space and stays the
 * fingerprint key; this reads it as SQL: no space around `.`, `::` and inside brackets, none before `,`, and a call's
 * parenthesis against its name. Comparison operators stay together and quoted names keep their own spaces.
 */
export function displayDatabaseStatementShape(shape: string): string {
    const tokens = shape.match(/"(?:[^"]|"")*"|`(?:[^`]|``)*`|\S+/g) ?? [];
    let text = '';
    tokens.forEach((token, index) => {
        const previous = tokens[index - 1];
        const tight = previous === undefined || TIGHT_BEFORE.has(token) || TIGHT_AFTER.has(previous)
            || COMPOUND_COMPARISONS.has(previous + token)
            || (token === '(' && /^[A-Za-z_][\w$]*$/.test(previous) && !SPACED_BEFORE_PAREN.has(previous.toLowerCase()));
        text += (tight ? '' : ' ') + token;
    });
    return text;
}
