/**
 * The Happier exceptions Triage detail surface (P7 J2, D30/D34).
 *
 * Triage mounts this renderer in its detail frame and hands it one `TriageDetailSurfaceInputV1`,
 * admitted here through the published schema. The frame owns the header, the state, Investigate
 * and the tab strip; this surface renders the panels the source declares (Overview, Stack trace,
 * Occurrences) and its own lifecycle writes as the frame's `actions` panel.
 *
 * Issue facts (title, status, counts, versions) are Account data and arrive with the exact read.
 * Occurrences and stacks stay on the collector and are read only while their panel is open. A
 * Team-shared issue uses its Issue ID so the collector can admit the read without exposing its grouping value.
 */

import { telemetryComparisonReasons } from './comparisonReasons.js';
import * as React from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import {
  Action,
  Banner,
  Button,
  CodeBlock,
  CountedDisclosureItem,
  EmptyState,
  ErrorState,
  FreshnessLine,
  Item,
  ItemGroup,
  List,
  LoadingState,
  PropertyList,
  Screen,
  Stack,
  Text,
  defineUiSurface,
  useExecutePluginAction,
  usePluginHostApi,
  usePluginResource,
  usePluginTranslation,
  useSurfaceContext,
  useTabPanelActivity,
  type PropertyListItem,
} from '@happier-dev/plugin-ui';
import {
  renderTriageAssigneeFace,
  TriageDetailInstance,
  TriageDetailPanel,
  TriageDetailSpread,
  TriageDetailStory,
  TriageSourceWrites,
  type TriageDetailTrendV1,
  useTriageAssigneeDirectory,
  useTriageAssigneeNames,
  useTriageDetailPanelOpener,
  type TriageDetailSpreadTileV1,
  useTriagePostMutationCompletion,
  useTriageSelfAssigneeLabel,
  type TriageSourceWriteSettlementV1,
  type TriageSourceWriteV1,
} from '@happier-dev/triage-sources/ui';
import {
  TriageDetailSurfaceInputV1Schema,
  formatTriageCountV1 as formatCount,
  formatTriageTimestampV1 as formatTimestamp,
  type TriageDetailSurfaceInputV1,
} from '@happier-dev/triage-protocol/v1';
import {
  TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1,
  TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 } from '@happier-dev/plugin-sdk/protocol';

import {
  exceptionDetailDataSchema,
  exceptionIssueTransitionResultSchema,
  exceptionIssuesRefreshResultSchema,
  type ExceptionDetailDataV1,
  type ExceptionIssueEditV1,
} from '../exceptions/contracts.js';
import { HAPPIER_PAGE_METRICS, formatHappierDuration } from '@happier-dev/plugin-ui/components';
import { OccurrenceRequest, useOccurrenceTrace } from './occurrenceRequest.js';
import { describeTelemetryEnvironment } from './widgets/telemetryWidgetModel.js';
import {
  EXCEPTION_TREND_BUCKET_MS,
  OCCURRENCES_ACTION,
  TELEMETRY_PLUGIN_ID,
  useExceptionOccurrences,
  type ExceptionOccurrenceAddressV1,
  type ExceptionOccurrencesControllerV1,
  type ExceptionOccurrenceV1,
  type ExceptionReadFailureV1,
} from './exceptionReads.js';

const TRANSITION_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(
    TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1,
  ),
});
const REFRESH_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1),
});

const PANEL_RETENTION = Object.freeze({
  overview: 'discard',
  'stack-trace': 'discard',
  occurrences: 'retain',
} as const);

type Translate = ReturnType<typeof usePluginTranslation>;

/* ------------------------------------------------------------------ facts */

/** The request the occurrence happened in, as the lab's rail reads it: "500 · 412 ms". */
function occurrenceRequestFacts(occurrence: ExceptionOccurrenceV1, locale: string): string | null {
  const facts = [
    typeof occurrence.httpStatusCode === 'number' ? String(occurrence.httpStatusCode) : null,
    typeof occurrence.durationMs === 'number' ? formatHappierDuration(occurrence.durationMs, locale) : null,
  ].filter((part): part is string => part !== null);
  return facts.length === 0 ? null : facts.join(' · ');
}

function occurrenceLine(occurrence: ExceptionOccurrenceV1): string {
  return [occurrence.serviceVersion, occurrence.serviceName]
    .filter(
      (part): part is string => typeof part === 'string' && part.length > 0,
    )
    .join(' · ');
}

const MAX_OCCURRENCE_FORMATTERS = 64;
let lastOccurrenceDateTimeCtor: typeof Intl.DateTimeFormat | undefined;
const occurrenceDateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function getOccurrenceDateTimeFormatter(locale: string, sameDay: boolean): Intl.DateTimeFormat | null {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.DateTimeFormat : undefined;
  if (typeof Ctor !== 'function') return null;
  if (lastOccurrenceDateTimeCtor !== Ctor) {
    occurrenceDateTimeFormatters.clear();
    lastOccurrenceDateTimeCtor = Ctor;
  }
  const key = `${locale}\0${sameDay ? '1' : '0'}`;
  let formatter = occurrenceDateTimeFormatters.get(key);
  if (formatter === undefined) {
    if (occurrenceDateTimeFormatters.size >= MAX_OCCURRENCE_FORMATTERS) {
      const oldest = occurrenceDateTimeFormatters.keys().next().value;
      if (oldest !== undefined) occurrenceDateTimeFormatters.delete(oldest);
    }
    formatter = new Ctor(locale, {
      ...(sameDay ? {} : { month: 'short', day: 'numeric' }),
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
    });
    occurrenceDateTimeFormatters.set(key, formatter);
  }
  return formatter;
}

/**
 * An occurrence's time: the clock alone, with its day only where the day changes (the first row when it is not
 * today, then the first row of each earlier day), so a column of one day never repeats its date.
 */
function occurrenceWhen(locale: string, atMs: number, previousMs: number): string {
  const sameDay = new Date(atMs).toDateString() === new Date(previousMs).toDateString();
  const formatter = getOccurrenceDateTimeFormatter(locale, sameDay);
  return formatter ? formatter.format(atMs) : new Date(atMs).toISOString();
}

/** The lifecycle sentence under the exception: what changed, never a second copy of the frame's state word. */
function lifecycleSentence(
  data: ExceptionDetailDataV1,
  text: Translate,
  locale: string,
  nowMs: number,
): string | null {
  const resolution = data.resolution;
  if (
    data.status === 'open' &&
    data.regressed === true &&
    resolution !== undefined
  ) {
    const when = formatTimestamp(locale, resolution.atMs, 'relative', nowMs);
    return resolution.version === undefined
      ? text(
          'plugins.telemetry.exceptions.regressedAfter',
          'Came back after it was resolved {when}',
        ).replace('{when}', when)
      : text(
          'plugins.telemetry.exceptions.regressedAfterVersion',
          'Came back after it was resolved in {version}, {when}',
        )
          .replace('{version}', resolution.version)
          .replace('{when}', when);
  }
  if (data.status === 'resolved' && resolution !== undefined) {
    const when = formatTimestamp(locale, resolution.atMs, 'relative', nowMs);
    return resolution.version === undefined
      ? text(
          'plugins.telemetry.exceptions.resolvedAt',
          'Resolved {when}',
        ).replace('{when}', when)
      : text(
          'plugins.telemetry.exceptions.resolvedIn',
          'Resolved in {version}, {when}',
        )
          .replace('{version}', resolution.version)
          .replace('{when}', when);
  }
  return null;
}

function formatVerificationTraffic(
  count: number, window: Readonly<{ since: number; until: number }>, locale: string, nowMs: number, text: Translate,
) {
  return text('plugins.telemetry.exceptions.verification.observedTraffic', '{count} observed requests · {from} to {to}')
    .replace('{count}', formatCount(locale, count, 'plain'))
    .replace('{from}', formatTimestamp(locale, window.since, 'absolute', nowMs))
    .replace('{to}', formatTimestamp(locale, window.until, 'absolute', nowMs));
}

function FixVerification({ data, locale, nowMs }: Readonly<{
  data: ExceptionDetailDataV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const verification = data.fixVerification;
  if (!verification) return null;
  if (verification.status === 'recurred') {
    return <Banner tone="warning" title={text('plugins.telemetry.exceptions.verification.recurred', 'The issue recurred after resolution')} />;
  }
  const version = data.resolution?.version;
  if (!version) return null;
  if (verification.status === 'inconclusive') {
    const description = verification.reason === 'no_traffic'
      ? text('plugins.telemetry.exceptions.verification.noTraffic', 'No requests observed for {version} since resolution.')
      : text('plugins.telemetry.exceptions.verification.historyUnavailable', 'Traffic history for {version} is unavailable.');
    const coverage = data.fixVerificationCoverage;
    const reasons = coverage === undefined ? [description.replace('{version}', version)] : [
      text('plugins.telemetry.exceptions.verification.incompleteCoverage', 'Traffic coverage for {version} is incomplete.').replace('{version}', version),
      ...telemetryComparisonReasons(coverage.reasons, (key, fallback) => text(`plugins.telemetry.comparison.${key}`, fallback)),
    ];
    const traffic = coverage?.requestCount === undefined ? undefined
      : formatVerificationTraffic(coverage.requestCount, coverage.window, locale, nowMs, text);
    return <Banner tone="info"
      title={text('plugins.telemetry.exceptions.verification.inconclusive', 'Fix verification inconclusive')}
      description={traffic === undefined ? reasons.join(' ') : [...reasons, traffic].join(' ')} />;
  }
  return <Banner tone="success"
    title={text('plugins.telemetry.exceptions.verification.verified', 'No recurrence since {version}').replace('{version}', version)}
    description={formatVerificationTraffic(verification.requestCount, verification.window, locale, nowMs, text)} />;
}

function spreadTiles(
  data: ExceptionDetailDataV1,
  requestsAffected: number | 'pending' | null,
  trendWindowLabel: string,
  text: Translate,
  locale: string,
): readonly TriageDetailSpreadTileV1[] {
  return [
    // Counts cover the collector's retained window, so the total is approximate.
    {
      kind: 'count',
      id: 'events',
      label: text('plugins.telemetry.exceptions.events', 'Events'),
      value: `~${formatCount(locale, data.count, 'compact')}`,
      windowLabel: text('plugins.telemetry.exceptions.retentionWindow', 'Collector retention window'),
    },
    // Distinct traces the group reached in the trend's window; occurrences without trace context aren't counted.
    ...(requestsAffected === null
      ? []
      : [
          {
            kind: 'count' as const,
            id: 'requests-affected',
            label: text(
              'plugins.telemetry.exceptions.requestsAffected',
              'Requests affected',
            ),
            ...(requestsAffected === 'pending' ? { pending: true as const } : { value: formatCount(locale, requestsAffected, 'compact') }),
            windowLabel: trendWindowLabel,
          },
        ]),
    ...(data.resolution?.version === undefined
      ? []
      : [
          {
            kind: 'text' as const,
            id: 'resolved-in',
            label: text(
              'plugins.telemetry.exceptions.resolvedInTile',
              'Resolved in',
            ),
            value: data.resolution.version,
          },
        ]),
  ];
}

/** The collector's per-bucket counts and first-read state as the shared Spread trend. */
function trendOf(
  controller: ExceptionOccurrencesControllerV1 | null,
  text: Translate,
  windowLabel: string,
): Readonly<{ trend: TriageDetailTrendV1 | null; requestsAffected: number | 'pending' | null }> {
  const state = controller?.state;
  if (state === undefined || state.kind === 'disabled' || state.kind === 'unavailable')
    return { trend: null, requestsAffected: null };
  const labels = {
    label: text(
      'plugins.telemetry.exceptions.trendLabel',
      'Events every {hours} hours',
    ).replace('{hours}', String(EXCEPTION_TREND_BUCKET_MS / 3_600_000)),
    windowLabel,
  };
  if (state.kind !== 'ready') return { trend: { ...labels, pending: true }, requestsAffected: 'pending' };
  const snapshot = state.trend;
  if (snapshot === null) return { trend: null, requestsAffected: state.requestsAffected };
  const last = snapshot.buckets.at(-1);
  const partial = last !== undefined && last.since <= snapshot.readAtMs && snapshot.readAtMs < last.until ? last : undefined;
  return {
    requestsAffected: state.requestsAffected,
    trend: {
      ...labels,
      ...(partial === undefined ? {} : { partialLabel: text('plugins.telemetry.exceptions.trendPartial', 'So far') }),
      points: snapshot.buckets.map(bucket => bucket === partial
        ? { atMs: snapshot.readAtMs, count: bucket.count, partial: true }
        : { atMs: bucket.since, count: bucket.count }),
    },
  };
}

/**
 * The Account record keeps the counts of its last write: routine arrivals reach only the collector (P7 F18a).
 * Opening the overview is the demand for them. The collector's writer refreshes the record once per opened
 * issue, and only when it changed does Triage re-read the entry, so Events, the Occurrences tab and the
 * list row read one current count beside the trend and Requests affected.
 */
function useDemandedIssueCounts(
  data: ExceptionDetailDataV1,
  refresh: Readonly<{ serverId: string; issueId: string; signal: AbortSignal }> | null,
): void {
  const complete = useTriagePostMutationCompletion();
  const { execute } = useExecutePluginAction(REFRESH_ACTION);
  const demanded = React.useRef<string | null>(null);
  const shown = React.useRef({ count: data.count, lastSeenAtMs: data.lastSeenAtMs });
  shown.current = { count: data.count, lastSeenAtMs: data.lastSeenAtMs };
  const environmentId = data.environmentId;
  const serverId = refresh?.serverId;
  const issueId = refresh?.issueId;
  const signal = refresh?.signal;
  React.useEffect(() => {
    if (serverId === undefined || issueId === undefined || signal === undefined || demanded.current === issueId) return;
    demanded.current = issueId;
    void execute({ serverId, environmentId, issueId }, { signal }).then((result) => {
      if (result.status !== 'success') return;
      const parsed = exceptionIssuesRefreshResultSchema.safeParse(result.result);
      const issue = parsed.success ? parsed.data.issue : undefined;
      if (issue === undefined || (issue.count === shown.current.count && issue.lastSeenAtMs === shown.current.lastSeenAtMs)) return;
      return complete();
    }).catch(() => undefined);
  }, [complete, environmentId, execute, issueId, serverId, signal]);
}

function OverviewPanel({
  data,
  shared,
  controller,
  locale,
  nowMs,
  metadataEditor,
  refresh,
}: Readonly<{
  data: ExceptionDetailDataV1;
  shared: boolean;
  /** The owner's own issue: its Account counts are demanded when the overview opens. Null for a Team-shared copy. */
  refresh: Readonly<{ serverId: string; issueId: string; signal: AbortSignal }> | null;
  /** Null for a Team-shared issue: its trend lives on the owner's collector. */
  controller: ExceptionOccurrencesControllerV1 | null;
  locale: string;
  nowMs: number;
  metadataEditor: ExceptionMetadataEditor | undefined;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { active } = useTabPanelActivity();
  // The Home names the Environment; a teammate's shared copy says nothing about an Environment it may not open.
  const serverId = useSurfaceContext().accountScope?.serverId;
  const { resource: environments } = usePluginResource({ hostRead: 'deployments.environments.list',
    input: { serverId: serverId ?? '', environmentIds: [data.environmentId] } }, { enabled: active && !shared && serverId !== undefined });
  const environmentBytes = environments.value?.bytes;
  const environmentName = React.useMemo(() => environmentBytes
    ? describeTelemetryEnvironment(environmentBytes, data.environmentId) : null, [environmentBytes, data.environmentId]);
  const demand = controller?.demand;
  React.useEffect(() => {
    if (active) demand?.();
  }, [active, demand]);
  useDemandedIssueCounts(data, active ? refresh : null);
  const trendWindowLabel = text('plugins.telemetry.exceptions.trendWindow', 'Last 7 days');
  const { trend, requestsAffected } = trendOf(controller, text, trendWindowLabel);
  // The Resolved-in tile states a named fix; the sentence speaks only when there is no version to name.
  const sentence =
    data.resolution?.version === undefined
      ? lifecycleSentence(data, text, locale, nowMs)
      : null;
  // The step's facts and the issue's own properties read as one label column and one value column (lab c7 `kv`).
  const facts: PropertyListItem[] = [
    ...(environmentName === null ? [] : [{ id: 'environment',
      label: text('plugins.telemetry.exceptions.environment', 'Environment'), value: environmentName }]),
    ...(data.serviceName ? [{ id: 'service',
      label: text('plugins.telemetry.exceptions.service', 'Service'), value: data.serviceName }] : []),
    ...(data.lastServiceVersion ? [{ id: 'latest-version',
      label: text('plugins.telemetry.exceptions.latestVersion', 'Latest version'), value: data.lastServiceVersion }] : []),
    ...(data.topFrame ? [{ id: 'top-frame',
      label: text('plugins.telemetry.exceptions.topFrame', 'Top frame'), value: data.topFrame }] : []),
    // When it happened is a fact of the report; the Spread step keeps its counts (lab c7 `errorOverview`).
    { id: 'first-seen', label: text('plugins.telemetry.exceptions.firstSeen', 'First seen'),
      value: formatTimestamp(locale, data.firstSeenAtMs, 'relative', nowMs) },
    { id: 'last-seen', label: text('plugins.telemetry.exceptions.lastSeen', 'Last seen'),
      value: formatTimestamp(locale, data.lastSeenAtMs, 'relative', nowMs) },
  ];
  const spread = (
    <TriageDetailSpread
      tiles={spreadTiles(data, requestsAffected, trendWindowLabel, text, locale)}
      trend={trend}
      locale={locale}
      nowMs={nowMs}
    />
  );
  return (
    <TriageDetailStory kind="error" changes={spread}>
      {sentence === null ? null : <Text variant="body" value={sentence} />}
      <FixVerification data={data} locale={locale} nowMs={nowMs} />
      <ExceptionIssueProperties data={data} editor={metadataEditor} facts={facts} />
      {shared ? <SharedNote /> : null}
    </TriageDetailStory>
  );
}

function SharedNote(): React.ReactElement {
  return (
    <Text
      variant="meta"
      tone="neutral"
      valueKey="plugins.telemetry.exceptions.sharedNote"
      fallback="A Team shared this issue with you. Its occurrences and stacks stay on the owner’s collector."
    />
  );
}

/* ---------------------------------------------------------- collector reads */

function OccurrenceHomeUnavailable(): React.ReactElement {
  return (
    <EmptyState
      title="Occurrences unavailable"
      titleKey="plugins.telemetry.exceptions.occurrenceHomeUnavailable"
      description="Open this issue from its Home to read occurrences and stacks."
      descriptionKey="plugins.telemetry.exceptions.occurrenceHomeUnavailable.description"
    />
  );
}

function ExceptionsOff(): React.ReactElement {
  return (
    <EmptyState
      title="Exceptions are off for this Environment"
      titleKey="plugins.telemetry.exceptions.disabled"
      description="Turn Exceptions on in the Environment’s Telemetry to read occurrences again. The issue, its counts and its status stay here."
      descriptionKey="plugins.telemetry.exceptions.disabled.description"
    />
  );
}

function CollectorUnavailable({ failure, onRetry }: Readonly<{ failure: ExceptionReadFailureV1; onRetry?: () => void }>): React.ReactElement {
  return (
    <ErrorState
      kind="unavailable"
      title="The collector isn’t answering"
      titleKey="plugins.telemetry.exceptions.collectorUnavailable"
      description={failure.message}
      details={failure.code}
      onRetry={onRetry}
    />
  );
}

/** Team reads start at the host-presented press, which can carry the present person's Home admission. */
function OccurrenceReadControl({ controller, mode, title, titleKey }: Readonly<{
  controller: NonNullable<ExceptionOccurrencesControllerV1['presentedRead']>;
  mode: Parameters<NonNullable<ExceptionOccurrencesControllerV1['presentedRead']>>[0];
  title: string;
  titleKey: string;
}>): React.ReactElement | null {
  const { active, activeSignal } = useTabPanelActivity();
  return active ? (
    <Action.Control action={OCCURRENCES_ACTION} controller={controller(mode)} signal={activeSignal}
      title={title} titleKey={titleKey} variant="plain" />
  ) : null;
}

function OccurrencesPanel({
  controller,
  locale,
  nowMs,
}: Readonly<{
  controller: ExceptionOccurrencesControllerV1;
  locale: string;
  nowMs: number;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { active } = useTabPanelActivity();
  const openStack = useTriageDetailPanelOpener('stack-trace');
  const { demand, presentedRead, select, state } = controller;
  React.useEffect(() => {
    if (active) demand();
  }, [active, demand]);
  // Each row's predecessor in the newest-first list, so a row names its day only where the day changes.
  const items = 'items' in state ? state.items : null;
  const previousAt = React.useMemo(() => {
    const previous = new Map<string, number>();
    items?.forEach((occurrence, index) => {
      if (index > 0) previous.set(occurrence.id, items[index - 1]!.at);
    });
    return previous;
  }, [items]);

  if (state.kind === 'idle' && presentedRead) {
    return <OccurrenceReadControl controller={presentedRead} mode="first" title="Load occurrences"
      titleKey="plugins.telemetry.exceptions.loadOccurrences" />;
  }
  if (state.kind === 'idle' || state.kind === 'loading')
    return (
      <LoadingState
        title="Reading occurrences from the collector"
        titleKey="plugins.telemetry.exceptions.readingOccurrences"
      />
    );
  if (state.kind === 'disabled') return <ExceptionsOff />;
  if (state.kind === 'unavailable')
    return (
      <Stack gap="small">
        <CollectorUnavailable failure={state.failure} onRetry={presentedRead ? undefined : controller.retry} />
        {presentedRead ? <OccurrenceReadControl controller={presentedRead} mode="first" title="Retry"
          titleKey="plugins.telemetry.exceptions.retry" /> : null}
      </Stack>
    );

  return (
    <List
      accessibilityLabel={text(
        'plugins.telemetry.exceptions.occurrencesLabel',
        'Occurrences of this exception, newest first',
      )}
      items={state.items}
      keyForItem={(occurrence) => occurrence.id}
      selection={{
        selectedKey: controller.selected?.id ?? null,
        onSelectedKeyChange: (occurrenceId) => {
          select(occurrenceId);
          openStack?.();
        },
      }}
      header={
        state.failure === null ? undefined : (
          <Stack gap="small">
            <FreshnessLine
              tone="warning"
              asOf={state.readAtMs}
              now={nowMs}
              reason={state.failure.message}
              action={presentedRead ? undefined : {
                label: text('plugins.telemetry.exceptions.retry', 'Retry'),
                onPress: controller.retry,
              }}
            />
            {presentedRead ? <OccurrenceReadControl controller={presentedRead} mode="first" title="Retry"
              titleKey="plugins.telemetry.exceptions.retry" /> : null}
          </Stack>
        )
      }
      empty={
        <EmptyState
          title="No occurrences kept"
          titleKey="plugins.telemetry.exceptions.noOccurrences"
          description="The collector no longer keeps this issue’s occurrences. Its counts and status stay here."
          descriptionKey="plugins.telemetry.exceptions.noOccurrences.description"
        />
      }
      footer={
        !state.hasMore ? undefined : presentedRead ? (
          <OccurrenceReadControl controller={presentedRead} mode="more" title="Older occurrences"
            titleKey="plugins.telemetry.exceptions.olderOccurrences" />
        ) : (
          <Button
            title={text(
              'plugins.telemetry.exceptions.olderOccurrences',
              'Older occurrences',
            )}
            variant="plain"
            busy={state.loadingMore}
            onPress={controller.loadMore}
          />
        )
      }
      renderItem={(occurrence) => {
        const line = occurrenceLine(occurrence);
        const request = occurrenceRequestFacts(occurrence, locale);
        return (
          <Item
            title={occurrenceWhen(locale, occurrence.at, previousAt.get(occurrence.id) ?? nowMs)}
            {...(line.length === 0 ? {} : { subtitle: line })}
            {...(request === null ? {} : { detail: request })}
            accessibilityRole="option"
          />
        );
      }}
    />
  );
}

type StackFrameV1 = Readonly<{ name: string; location: string | null; library: boolean }>;

/** The excerpt keeps the sheet's row insets, so its lines start on the frames' text edge. */
const SOURCE_CONTEXT_INSET = Object.freeze({
  paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
  paddingBottom: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx,
});

/** `at name (file:line:col)` / `at file:line:col` lines of a redacted JS stack; anything else stays text. */
function parseStackFrames(stacktrace: string): readonly StackFrameV1[] | null {
  const lines = stacktrace.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  const frames: StackFrameV1[] = [];
  for (const line of lines) {
    if (!line.startsWith('at ')) continue;
    const body = line.slice(3);
    const named = /^(.*?) \((.*)\)$/u.exec(body);
    const name = named ? named[1]! : body;
    const location = named ? named[2]! : null;
    const where = location ?? body;
    frames.push({
      name,
      location,
      library: where.includes('node_modules') || where.startsWith('node:'),
    });
  }
  return frames.length === 0 ? null : frames;
}

/** The line a `file:line:col` location points at, when it names one. */
function locationLine(location: string | null): number | null {
  const match = location === null ? null : /:(\d+)(?::\d+)?$/u.exec(location);
  return match ? Number(match[1]) : null;
}

/**
 * The exporter's source excerpt under the frame that threw (lab p7Issues occurrence), in the shared code well with
 * the throwing line on its failure band when the excerpt numbers its lines. Shown exactly as supplied.
 */
function SourceContext({ excerpt, line }: Readonly<{ excerpt: string; line: number | null }>): React.ReactElement {
  const marked = line === null ? -1 : excerpt.split('\n').findIndex((sourceLine) => {
    const numbered = /^\s*(\d+)\b/u.exec(sourceLine);
    return numbered !== null && Number(numbered[1]) === line;
  });
  return (
    <Stack gap="none" testID="telemetry.exception.source-context" style={SOURCE_CONTEXT_INSET}>
      <CodeBlock code={excerpt} selectable {...(marked < 0 ? {} : { markedLines: [marked + 1] })} />
    </Stack>
  );
}

const StackFrames = React.memo(function StackFrames({ stacktrace, sourceContext, libraryTitle }: Readonly<{
  stacktrace: string;
  sourceContext: string | null;
  libraryTitle: string;
}>): React.ReactElement {
  const frames = parseStackFrames(stacktrace);
  if (frames === null) return <CodeBlock code={stacktrace} selectable />;
  const own = frames.filter((frame) => !frame.library);
  const library = frames.filter((frame) => frame.library);
  const row = (frame: StackFrameV1, index: number) => (
    <Item
      key={`${index}:${frame.name}:${frame.location ?? ''}`}
      identifier
      title={frame.name}
      titleNumberOfLines={1}
      {...(frame.location === null ? {} : { detail: frame.location })}
    />
  );
  const shown = own.length > 0 ? own : library;
  return (
    <>
      {shown.slice(0, 1).map(row)}
      {/* The source sits under the top in-app frame only; without an excerpt the frame stands alone. */}
      {sourceContext !== null && own.length > 0 ? (
        <SourceContext key="source-context" excerpt={sourceContext} line={locationLine(own[0]!.location)} />
      ) : null}
      {shown.slice(1).map((frame, index) => row(frame, index + 1))}
      {own.length > 0 && library.length > 0 ? (
        <CountedDisclosureItem title={libraryTitle} count={library.length}>
          {library.map(row)}
        </CountedDisclosureItem>
      ) : null}
    </>
  );
});

function StackTracePanel({
  controller,
  trace,
  data,
  locale,
  nowMs,
  signal,
}: Readonly<{
  controller: ExceptionOccurrencesControllerV1;
  trace: ReturnType<typeof useOccurrenceTrace>;
  data: ExceptionDetailDataV1;
  locale: string;
  nowMs: number;
  signal: AbortSignal;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { active } = useTabPanelActivity();
  const { demand, demandStack, presentedRead, selected, state, stack } = controller;
  const demandTrace = trace.demand;
  const canReadTrace = !presentedRead || stack?.kind === 'ready';
  React.useEffect(() => {
    if (!active) return;
    demand();
    if (selected !== null) {
      demandStack();
      if (canReadTrace) demandTrace();
    }
  }, [active, canReadTrace, demand, demandStack, demandTrace, selected]);

  if (state.kind === 'idle' && presentedRead) {
    return <OccurrenceReadControl controller={presentedRead} mode="first" title="Load occurrences"
      titleKey="plugins.telemetry.exceptions.loadOccurrences" />;
  }
  if (state.kind === 'disabled') return <ExceptionsOff />;
  if (state.kind === 'unavailable')
    return (
      <Stack gap="small">
        <CollectorUnavailable failure={state.failure} onRetry={presentedRead ? undefined : controller.retry} />
        {presentedRead ? <OccurrenceReadControl controller={presentedRead} mode="first" title="Retry"
          titleKey="plugins.telemetry.exceptions.retry" /> : null}
      </Stack>
    );
  if (state.kind === 'ready' && selected === null) {
    return (
      <EmptyState
        title="No occurrence kept"
        titleKey="plugins.telemetry.exceptions.noStack"
        description="The collector no longer keeps an occurrence of this issue to read a stack from."
        descriptionKey="plugins.telemetry.exceptions.noStack.description"
      />
    );
  }
  if (selected !== null && stack === null && presentedRead) {
    return <OccurrenceReadControl controller={presentedRead} mode="stack" title="Load stack trace"
      titleKey="plugins.telemetry.exceptions.loadStack" />;
  }
  if (selected === null || stack === null || stack.kind === 'loading')
    return (
      <LoadingState
        title="Reading the stack"
        titleKey="plugins.telemetry.exceptions.readingStack"
      />
    );
  if (stack.kind === 'unavailable')
    return (
      <Stack gap="small">
        <CollectorUnavailable failure={stack.failure} onRetry={presentedRead ? undefined : demandStack} />
        {presentedRead ? <OccurrenceReadControl controller={presentedRead} mode="stack" title="Retry"
          titleKey="plugins.telemetry.exceptions.retry" /> : null}
      </Stack>
    );

  const newest = state.kind === 'ready' && state.items[0]?.id === selected.id;
  const when = formatTimestamp(locale, selected.at, 'absolute', nowMs);
  const line = occurrenceLine(selected);
  const recorded = (newest
    ? text(
        'plugins.telemetry.exceptions.newestOccurrence',
        'Newest occurrence, recorded {when}',
      )
    : text(
        'plugins.telemetry.exceptions.selectedOccurrence',
        'Selected occurrence, recorded {when}',
      )
  ).replace('{when}', line.length === 0 ? when : `${when} · ${line}`);
  const grouped = data.topFrame
    ? text(
        'plugins.telemetry.exceptions.groupedBy',
        'Grouped by type, message and top frame {frame}',
      ).replace('{frame}', data.topFrame)
    : null;
  // The frame header already names the exception; the panel opens on its frames.
  return (
    <Stack gap="large">
      <ItemGroup
        description={grouped === null ? recorded : `${recorded}\n${grouped}`}
        surface="sheet"
        accessibilityLabel={text('plugins.telemetry.exceptions.stackTitle', 'Stack trace')}
      >
        {stack.stacktrace === null ? (
          <EmptyState
            title="No stack recorded"
            titleKey="plugins.telemetry.exceptions.noStackRecorded"
            description="This occurrence arrived without a stack trace."
            descriptionKey="plugins.telemetry.exceptions.noStackRecorded.description"
          />
        ) : (
          <StackFrames stacktrace={stack.stacktrace} sourceContext={stack.sourceContext} libraryTitle={text(
            'plugins.telemetry.exceptions.libraryFrames', 'Frames from libraries and Node',
          )} />
        )}
      </ItemGroup>
      <OccurrenceRequest
        read={trace}
        occurrence={selected}
        locale={locale}
        signal={signal}
      />
    </Stack>
  );
}

/* ------------------------------------------------------------------ writes */

type ExceptionMetadataEdit = Extract<ExceptionIssueEditV1, { action: 'assign' | 'link_tracker' }>;
type ExceptionMetadataEditor = Readonly<{
  busy: boolean;
  commit(edit: ExceptionMetadataEdit): Promise<boolean>;
}>;
const UNASSIGNED: readonly string[] = Object.freeze([]);

function ExceptionIssueProperties({ data, editor, facts }: Readonly<{
  data: ExceptionDetailDataV1;
  editor: ExceptionMetadataEditor | undefined;
  /** The report's read-only facts, first in the same list so every value stands on one edge. */
  facts: readonly PropertyListItem[];
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const { accountScope } = useSurfaceContext();
  const directory = useTriageAssigneeDirectory({ happier: editor !== undefined, scope: accountScope });
  const viewerName = useTriageSelfAssigneeLabel(accountScope?.accountId);
  const names = useTriageAssigneeNames(viewerName, directory);
  const assigneeIds = data.assigneeIds ?? UNASSIGNED;
  const someone = text('plugins.telemetry.exceptions.assignees.unnamed', 'Someone');
  const choices = React.useMemo(() => {
    const listed = directory?.choices ?? [];
    const listedIds = new Set(listed.map(person => person.id));
    const assigned = assigneeIds.filter(id => !listedIds.has(id))
      .map(id => ({ id, label: names?.get(id) ?? someone }));
    return [...listed, ...assigned].map(person => ({ ...person, person: person.label }));
  }, [assigneeIds, directory?.choices, names, someone]);
  const shown = assigneeIds.map(id => names?.get(id) ?? someone);
  const trackerLink = data.trackerLink;
  const [linkFailure, setLinkFailure] = React.useState<{ message?: string; code?: string } | null>(null);
  const items: PropertyListItem[] = [...facts];
  if (editor !== undefined || shown.length > 0) {
    const label = text('plugins.telemetry.exceptions.assignees', 'Assignees');
    items.push({
      id: 'assignees', label,
      value: shown.length === 0 ? null : shown.join(', '),
      clearLabel: text('plugins.telemetry.exceptions.assignees.none', 'Nobody'),
      icon: 'assigned',
      ...(shown.length === 1 ? { valueLeading: renderTriageAssigneeFace(shown[0]!) } : {}),
      ...(editor === undefined ? {} : { editor: {
        kind: 'choices', searchable: true, value: assigneeIds, choices,
        ...(directory === undefined ? {} : { directory: directory.state }),
        onCommit: (next: readonly string[]) => editor.commit({ action: 'assign', assigneeIds: [...next] }),
      } }),
    });
  }
  if (editor !== undefined || trackerLink !== undefined) {
    const value = trackerLink?.url ?? null;
    items.push({
      id: 'tracker-link', label: text('plugins.telemetry.exceptions.trackerLink', 'Tracker link'), value,
      ...(editor === undefined ? {} : { editor: {
        kind: 'text', value, onCommit: (next: string | null) => {
          const url = next?.trim();
          return editor.commit({ action: 'link_tracker', trackerLink: url ? { kind: 'issue', url } : null });
        },
      } }),
    });
  }
  if (items.length === 0) return null;
  return (
    <Stack gap="small">
      <PropertyList items={items} disabled={editor?.busy ?? false} />
      {trackerLink === undefined ? null : (
        <Button variant="plain" size="small"
          title={text('plugins.telemetry.exceptions.trackerLink.open', 'Open linked tracker issue')}
          onPress={async () => {
            try {
              await host.openResource(trackerLink);
              setLinkFailure(null);
            } catch (error) {
              setLinkFailure(isPluginError(error) ? { message: error.message, code: error.code } : {});
            }
          }} />
      )}
      {linkFailure === null ? null : (
        <ErrorState kind="unavailable" title="Could not open the tracker link"
          titleKey="plugins.telemetry.exceptions.trackerLink.unavailable"
          {...(linkFailure.message === undefined ? {} : { description: linkFailure.message })}
          {...(linkFailure.code === undefined ? {} : { details: linkFailure.code })} />
      )}
    </Stack>
  );
}

function readTransition(result: unknown): TriageSourceWriteSettlementV1 {
  const parsed = exceptionIssueTransitionResultSchema.safeParse(result);
  if (!parsed.success) return { kind: 'uncertain' };
  return parsed.data.status === 'absent'
    ? { kind: 'refused' }
    : { kind: 'applied' };
}

function ExceptionWrites({
  data,
  issueId,
  serverId,
  header = false,
  children,
}: Readonly<{
  data: ExceptionDetailDataV1;
  issueId: string;
  serverId: string;
  /** Offer the lifecycle's next write (Resolve, Reopen, Stop ignoring) to the entry header (lab p7Issues/issue). */
  header?: boolean;
  children?: (editor: ExceptionMetadataEditor) => React.ReactNode;
}>): React.ReactElement {
  const { execution, execute } = useExecutePluginAction(TRANSITION_ACTION);
  const writes = React.useMemo((): readonly TriageSourceWriteV1[] => {
    // Whole keys, never built from the id: the translation check reads the ones written in the source.
    const write = (
      id: 'resolve' | 'reopen' | 'ignore' | 'unignore',
      [title, titleKey]: readonly [string, string],
      [appliedTitle, appliedTitleKey]: readonly [string, string],
    ): TriageSourceWriteV1 => ({
      id,
      action: TRANSITION_ACTION,
      input: {
        serverId,
        environmentId: data.environmentId,
        issueId,
        action: id,
      },
      title,
      titleKey,
      variant: 'secondary',
      appliedTitle,
      appliedTitleKey,
    });
    if (data.status === 'open')
      return [
        write('resolve', ['Resolve', 'plugins.telemetry.exceptions.write.resolve'],
          ['Resolved', 'plugins.telemetry.exceptions.write.resolve.applied']),
        write('ignore', ['Ignore', 'plugins.telemetry.exceptions.write.ignore'],
          ['Ignored', 'plugins.telemetry.exceptions.write.ignore.applied']),
      ];
    if (data.status === 'resolved')
      return [write('reopen', ['Reopen', 'plugins.telemetry.exceptions.write.reopen'],
        ['Reopened', 'plugins.telemetry.exceptions.write.reopen.applied'])];
    return [write('unignore', ['Stop ignoring', 'plugins.telemetry.exceptions.write.unignore'],
      ['No longer ignored', 'plugins.telemetry.exceptions.write.unignore.applied'])];
  }, [data.environmentId, data.status, issueId, serverId]);
  return <TriageSourceWrites writes={writes} sourceName="Happier" readResult={readTransition}
    {...(header ? { headerWrite: writes[0]!.id } : {})}
    {...(children === undefined ? {} : { children: ({ held, settle }) => children({
      busy: held || execution.status === 'pending',
      commit: async (edit) => !held && settle(edit.action, await execute({
        serverId, environmentId: data.environmentId, issueId, ...edit,
      }))?.kind === 'applied',
    }) })} />;
}

/* -------------------------------------------------------------- detail body */

function ExceptionGrantFailure({ data, issueId, serverId, signal }: Readonly<{
  data: ExceptionDetailDataV1;
  issueId: string;
  serverId: string;
  signal: AbortSignal;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const complete = useTriagePostMutationCompletion();
  const { execute: refresh } = useExecutePluginAction(REFRESH_ACTION);
  const failure = data.teamGrantFailure;
  if (!failure) return null;
  const writes: readonly TriageSourceWriteV1[] = [{
    id: 'grant-team-access',
    action: PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1.setGrant,
    input: {
      collectionRef: failure.collectionRef,
      rowId: issueId,
      principal: { kind: 'team', teamId: failure.teamId },
      accessLevel: 'view',
      expectedRevision: failure.revision,
    },
    title: 'Retry Team grant',
    titleKey: 'plugins.telemetry.exceptions.grant.retry',
    variant: 'secondary',
    readResult: () => ({ kind: 'applied' }),
  }];
  return (
    <Stack gap="small">
      <Banner
        tone="warning"
        title={text('plugins.telemetry.exceptions.grant.failed', 'Could not share this issue with its Team')}
        description={failure.code}
      />
      <TriageSourceWrites writes={writes} sourceName="Happier" onSettled={(_id, result) => {
        if (result.kind !== 'applied') return;
        // The Collection Action owns admission and the grant. The existing
        // demand refresh lets the collector acknowledge its settled result.
        void refresh({ serverId, environmentId: data.environmentId, issueId }, { signal })
          .then(result => result.status === 'success' ? complete() : undefined)
          .catch(() => undefined);
      }} />
    </Stack>
  );
}

function ExceptionDetailBody({
  input,
  data,
  signal,
}: Readonly<{
  input: TriageDetailSurfaceInputV1;
  data: ExceptionDetailDataV1;
  signal: AbortSignal;
}>): React.ReactElement {
  const { locale, accountScope } = useSurfaceContext();
  const text = usePluginTranslation();
  const nowMs = Date.now();
  const serverId = accountScope?.serverId;
  const fingerprint = data.fingerprint;
  const issueId = input.observation.entryRef.entryId;
  const shared = fingerprint === undefined;
  const writeServerId = shared ? undefined : serverId;
  const address = React.useMemo(
    (): ExceptionOccurrenceAddressV1 | null =>
      serverId === undefined
        ? null
        : { serverId, environmentId: data.environmentId, ...(fingerprint === undefined ? { issueId } : { fingerprint }) },
    [data.environmentId, fingerprint, issueId, serverId],
  );
  const controller = useExceptionOccurrences(address, signal);
  const traceSource = React.useMemo(() => address === null ? null : ({
    kind: 'environment' as const, serverId: address.serverId, environmentId: address.environmentId,
  }), [address]);
  const trace = useOccurrenceTrace(traceSource, controller.selected?.traceId ?? null, signal);
  const panels: Readonly<Record<string, React.ReactNode>> = {
    'stack-trace':
      address === null ? (
        <OccurrenceHomeUnavailable />
      ) : (
        <StackTracePanel
          controller={controller}
          trace={trace}
          data={data}
          locale={locale}
          nowMs={nowMs}
          signal={signal}
        />
      ),
    occurrences:
      address === null ? (
        <OccurrenceHomeUnavailable />
      ) : (
        <OccurrencesPanel
          controller={controller}
          locale={locale}
          nowMs={nowMs}
        />
      ),
    // Lifecycle writes go through the collector's single writer, which holds the owner's record.
    actions:
      writeServerId === undefined ? null : (
        <ExceptionWrites
          data={data}
          issueId={issueId}
          serverId={writeServerId}
        />
      ),
  };

  const panel = input.panel ?? 'overview';
  const renderPanel = (metadataEditor?: ExceptionMetadataEditor) => (
    <TriageDetailPanel
      scrollOwner={input.panelScrollOwner}
      panel={panel}
      retention={PANEL_RETENTION}
      ariaLabel={text('plugins.telemetry.exceptions.tabsLabel', 'Exception detail sections')}
      panels={{ ...panels, overview: <OverviewPanel data={data} shared={shared}
        controller={shared || address === null ? null : controller} locale={locale} nowMs={nowMs} metadataEditor={metadataEditor}
        refresh={writeServerId === undefined ? null : { serverId: writeServerId, issueId, signal }} /> }}
    />
  );
  return (
    <Screen safeArea>
      {panel === 'overview' && serverId !== undefined && data.teamGrantFailure ? (
        <ExceptionGrantFailure data={data} issueId={issueId} serverId={serverId} signal={signal} />
      ) : null}
      {/* The header's own write: Resolve beside Investigate, one press. The actions panel keeps every write. */}
      {panel === 'actions' || writeServerId === undefined ? renderPanel() : (
        <ExceptionWrites data={data} issueId={issueId} serverId={writeServerId} header>
          {renderPanel}
        </ExceptionWrites>
      )}
    </Screen>
  );
}

function ExceptionDetailSurface(context: RenderContext): React.ReactElement {
  const admitted = React.useMemo(() => {
    const parsed = TriageDetailSurfaceInputV1Schema.safeParse(
      context.launchInput,
    );
    if (!parsed.success) return null;
    const data = exceptionDetailDataSchema.safeParse(parsed.data.detailData);
    return data.success ? { input: parsed.data, data: data.data } : null;
  }, [context.launchInput]);

  if (admitted === null) {
    return (
      <Screen safeArea>
        <ErrorState
          title="This exception can’t be shown"
          titleKey="plugins.telemetry.exceptions.invalidInput"
          description="PRs & Issues handed over details this Telemetry build doesn’t accept."
          descriptionKey="plugins.telemetry.exceptions.invalidInput.description"
        />
      </Screen>
    );
  }
  return (
    <TriageDetailInstance scrollOwner={admitted.input.panelScrollOwner}>
      <ExceptionDetailBody
        input={admitted.input}
        data={admitted.data}
        signal={context.signal}
      />
    </TriageDetailInstance>
  );
}

/** The manifest names this exact universal CommonJS export. */
export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(ExceptionDetailSurface);
