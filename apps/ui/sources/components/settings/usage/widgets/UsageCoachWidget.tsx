import * as React from 'react';
import { useDeviceType } from '@/utils/platform/responsive';
import { View, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { ChartDatum, formatHappierDataExactShare, HAPPIER_DATA_METRICS, formatHappierDataExactValue, formatHappierDataValue, HappierDataMetric, HappierPressable, StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';
import type {
  UsageCoachConceptEvaluation,
  UsageCoachDetectorId,
  UsageCoachFinding,
  UsageCoachDigestSuggestion,
} from '@happier-dev/protocol/usage/coach/coachFinding';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { TriggerPopover } from '@/components/workflows/triggers/TriggerPopover';
import { useOpenNewSession } from '@/components/sessions/new/navigation/newSessionEntry';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { UsageCoachRemedy } from '@happier-dev/protocol/usage/coach/coachRemedy';
import { countUsageCheckedSessions } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { NoticeLine } from '@/components/ui/lists/NoticeLine';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { Item } from '@/components/ui/lists/Item';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { usePageRowMetrics } from '@/components/ui/lists/useResolvedItemDensity';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime, useStorage } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { UsagePooledValueDetails } from './plans/UsagePooledValueDetails';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { UsagePlanDisclosure, formatPlanCountdown } from './plans/UsagePlanParts';
import { accountKeyOf, useUsagePlans, useUsagePlansNowMs } from './plans/useUsagePlans';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { UsageCoachSettingsGroup } from '../UsageCoachSettingsGroup';
import { UsageWidgetPageAuthorityContext } from './usageWidgetPageContext';
import { useMcpServerCatalogForServer } from '@/components/settings/mcpServers/useMcpServersSettings';
import { mcpServerDisplayName } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import {
  UsageBodyInsufficient,
  UsageBodyReadFailed,
  UsageBodyReading,
  UsageCoverageLine,
  UsageShowAllRows,
  leadingUsageRows,
  useUsagePluginTheme,
  type UsageBodyProps,
  joinUsageCaption, useUsageCardCaptionFacts,
  usageDimensionLabel,
} from './usageBodyKit';
import { formatUsageObservedAt } from '@/sync/domains/usage/usageCalendarPresentation';
import { formatUsageDuration, formatUsageDurationExact, formatUsageLookbackPeriod } from './usageHowYouWorkPresentation';
import {
  createUsageCoachController,
  type UsageCoachAppliedEntry,
  type UsageCoachController,
  type UsageCoachSnapshot,
} from './usageCoachController';
import { orderUsageCoachFindings, projectUsageCoachFindings, projectUsageCoachTrend, readUsageCoachCategory, USAGE_COACH_CATEGORIES, type UsageCoachCategory, type UsageCoachOrder, readUsageCoachFailureMessage, readUsageCoachState, restoreUsageCoachFinding, USAGE_COACH_COVERAGE_SOURCES, readUsageCoachDigestFailureOptions } from './usageCoachPresentation';
import { isUsageCoachGlance, isUsageCoachStrip } from './usageWidgetFirstRead';
export { isUsageCoachStrip };
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useUsageDisclosureCommand } from './usageMountedControls';
import { UsageCoachAllowanceSessionScope, UsageCoachAllowanceSessions } from './UsageCoachAllowanceSessions';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const STRIP_FINDINGS = 3;
const DETECTOR_GLYPHS: Readonly<Record<UsageCoachDetectorId, IconName>> = {
  duplicated_instructions: 'file-text',
  model_misfit: 'cpu',
  idle_recaching: 'timer',
  approval_friction: 'hand',
  unused_allowance: 'speedometer',
  mcp_overhead: 'plug',
  repeated_file_reads: 'eye',
  compaction_storms: 'arrows-in',
  anomalous_looping_usage: 'repeat',
  cache_busting_prompt_changes: 'arrows-clockwise',
  outside_usage: 'terminal',
  context_bloat: 'stack',
  cache_economics: 'arrows-clockwise',
  effort_audit: 'cpu',
  subagent_fanout: 'stack',
};
const EMPTY_SNAPSHOT: UsageCoachSnapshot = {
  pending: [],
  applied: [],
  digest: null,
  error: null,
  approval: null,
  retired: true,
};

/** The finding's own line names its leading measurements; every measurement stays listed under Why. */
const COACH_LINE_MEASUREMENTS = 3;

function formatExactCoachValue(value: number, unit: UsageCoachFinding['measurements'][number]['unit'], currency?: string): string {
  return unit === 'currency' ? `${currency ?? 'USD'} ${formatHappierDataExactValue(value, getAppFormattingLocale())}`
    : unit === 'milliseconds' ? formatUsageDurationExact(value)
      : unit === 'bytes' ? formatWithCachedNumberFormatter(value, undefined, { style: 'unit', unit: 'byte', maximumSignificantDigits: 15 })
        : formatHappierDataExactValue(value, getAppFormattingLocale());
}

type CoachMetric = UsageCoachFinding['measurements'][number]['metric'];
/** Measurements that count things: their noun agrees with the count in every locale ("1 approval request", r230 #85). */
const COUNTED_COACH_METRICS = ['permission_requests', 'compactions', 'duplicate_injections', 'unchanged_reads',
  'failed_repetitions', 'unused_mcp_bindings'] as const satisfies readonly CoachMetric[];
type CountedCoachMetric = (typeof COUNTED_COACH_METRICS)[number];
const isCountedCoachMetric = (metric: CoachMetric): metric is CountedCoachMetric =>
  (COUNTED_COACH_METRICS as readonly CoachMetric[]).includes(metric);

function coachMetricLabel(measurement: UsageCoachFinding['measurements'][number]): string {
  const { metric } = measurement;
  return isCountedCoachMetric(metric) ? t(`usage.board.coach.metric_${metric}`, { count: measurement.value })
    : t(`usage.board.coach.metric_${metric as Exclude<CoachMetric, CountedCoachMetric>}`);
}

function formatMeasurement(
  measurement: UsageCoachFinding['measurements'][number],
  precision?: 'exact',
): string {
  if (precision === 'exact') {
    const value = isShareCoachMetric(measurement.metric) ? formatHappierDataExactShare(measurement.value, getAppFormattingLocale())
      : formatExactCoachValue(measurement.value, measurement.unit, measurement.currency);
    return `${value} ${coachMetricLabel(measurement)}`;
  }
  return `${formatMeasurementValue(measurement)} ${coachMetricLabel(measurement)}`;
}

/** A measured part of a whole: it reads as the share it is ("0% of input from cache"), never a bare "0". */
const isShareCoachMetric = (metric: CoachMetric) => metric === 'cache_hit_ratio' || metric === 'unused_allowance_share';

/** What was found, with its size where the finding measures one share. */
function coachFindingTitle(finding: UsageCoachFinding): string {
  const code = finding.summaryCode;
  if (code !== 'cache_economics_observed') return t(`usage.board.coach.summary_${code}`);
  const hit = finding.measurements.find(measurement => measurement.metric === 'cache_hit_ratio');
  return t('usage.board.coach.summary_cache_economics_observed', {
    percent: hit ? `${100 - Math.round(hit.value * 100)}%` : formatHappierDataValue(null),
  });
}

/** The figure alone, as a chart mark says it: the finding's line beside it already names the measure. */
function formatMeasurementValue(measurement: UsageCoachFinding['measurements'][number]): string {
  return (
    measurement.unit === 'currency'
      ? formatUsageCost(measurement.value, measurement.currency ?? 'USD')
      : measurement.unit === 'bytes'
        ? formatAppDataBytes(measurement.value, { kind: 'storage' })
        : measurement.unit === 'tokens'
          ? formatTokenCount(measurement.value)
          : measurement.unit === 'milliseconds'
            ? formatUsageDuration(measurement.value)
            : isShareCoachMetric(measurement.metric)
              ? `${Math.round(measurement.value * 100)}%`
              : formatWithCachedNumberFormatter(measurement.value));
}

function measurementHidesPrecision(measurement: UsageCoachFinding['measurements'][number]) {
  const value = measurement.unit === 'milliseconds' ? measurement.value / 1000
    : isShareCoachMetric(measurement.metric) ? measurement.value * 100 : measurement.value;
  return !formatMeasurement(measurement).includes(formatHappierDataExactValue(value, getAppFormattingLocale()));
}

/** One point per 5 px of the 180 px trend column: a dense series reads as its envelope, not a solid block. */
const TREND_POINTS = 36;

/**
 * The finding's own measured samples (lab d2coach-A mini chart): its first series as a quiet line with its peak as a
 * dot on the line and one caption line naming that figure. When it was seen is the chart's press and hover detail,
 * never a second caption line (82D Coach: one label layer per card). A single sample is one observation, not a trend,
 * so it draws nothing.
 */
function UsageCoachFindingTrend(props: Readonly<{ finding: UsageCoachFinding; testID: string; layout: 'side' | 'below' }>) {
  const chartTheme = useUsagePluginTheme();
  const { theme } = useUnistyles();
  const metrics = usePageRowMetrics('standard');
  const sample = props.finding.evidenceSeries?.find(entry => entry.points.length > 1);
  const trend = React.useMemo(() => sample ? projectUsageCoachTrend(sample, TREND_POINTS) : null, [sample]);
  if (!sample || !trend) return null;
  const peakValue = formatMeasurementValue({ ...sample, value: trend.peak.value });
  const caption = t('usage.board.coach.peakSample', { value: peakValue });
  const observedAt = formatUsageObservedAt(trend.peak.observedAtMs);
  const label = `${t('usage.board.coach.peakSample', { value: formatMeasurement({ ...sample, value: trend.peak.value }) })} · ${observedAt}`;
  // The domain ends at the peak, so its dot sits on the plot's top edge at the peak's own bucket.
  const peakIndex = trend.points.reduce((best, point, index) => point.y > trend.points[best]!.y ? index : best, 0);
  const dot = HAPPIER_DATA_METRICS.lineStrokePx * 2 + 1;
  return (
    <View style={props.layout === 'side' ? styles.trend : styles.trendBelow} testID={props.testID}>
      <View accessible accessibilityLabel={label}>
        <StackedSeriesChart theme={chartTheme} variant="line" size="inline" viewportHeight={24} label={label} decorative
          domain={{ min: 0, max: trend.peak.value }}
          series={[{ id: sample.metric, label, color: theme.colors.text.secondary, points: trend.points }]}
          renderPlotOverlay={plot => plot.centers[peakIndex] === undefined ? null : <View pointerEvents="none" testID={`${props.testID}.peakDot`}
            style={{ position: 'absolute', width: dot, height: dot, borderRadius: dot / 2, backgroundColor: theme.colors.text.primary,
              left: Math.min(Math.max(0, plot.centers[peakIndex]! - dot / 2), plot.width - dot), top: 0 }} />} />
      </View>
      {/* The caption is the press target for when the peak was seen; the chart itself stays a picture, never a button
          inside a button. */}
      <ChartDatum testID={`${props.testID}.peak`} datum={{ label: formatMeasurement({ ...sample, value: trend.peak.value }), value: observedAt }}>
        <Text style={[styles.quiet, { fontSize: metrics.subtitle.fontSize, lineHeight: metrics.subtitle.lineHeight }]} numberOfLines={1}>{caption}</Text>
      </ChartDatum>
    </View>
  );
}

/** A citation reads as its site; the full address stays in its accessible name and opens on press. */
function readCitationHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function formatModelResponseSource(source: NonNullable<UsageCoachFinding['modelComparison']>['modelResponseSource']): string {
  if (source?.kind === 'native' && source.connectedAccount) {
    const { service, accountId } = source.connectedAccount;
    return `${service.pluginId}/${service.localId} · ${accountId}`;
  }
  if (source?.kind === 'provider') {
    return `${source.providerId ?? t('usage.board.coach.modelProviderUnknown')} · ${source.providerConnectionId}`;
  }
  return t('usage.board.coach.modelProviderUnknown');
}

function remedyLabel(remedy: UsageCoachRemedy): string {
  switch (remedy.kind) {
    case 'setting':
      return t('usage.board.coach.apply_setting');
    case 'model':
      return t('usage.board.coach.apply_model');
    case 'mcp_binding':
      return remedy.enabled
        ? t('usage.board.coach.apply_mcp_on')
        : t('usage.board.coach.apply_mcp_off');
    case 'prepared_session':
      return t('usage.board.coach.apply_prepared_session');
    case 'recovery':
      return t('usage.board.coach.apply_recovery');
  }
}

function appliedLabel(entry: UsageCoachAppliedEntry): string {
  if (entry.undone) return t('usage.board.coach.undone');
  if (entry.result.spawnedSessionId)
    return t('usage.board.coach.sessionStarted');
  if (entry.result.reversalUnavailableReason === 'no_change')
    return t('usage.board.coach.noChange');
  if (!entry.result.reversal) return t('usage.board.coach.notReversible');
  return t('usage.board.coach.applied');
}

/** One mounted controller per captured Home/Account; it holds only what this person just did. */
function useUsageCoachController(
  onSettled: () => void,
): Readonly<{
  controller: UsageCoachController | null;
  snapshot: UsageCoachSnapshot;
  lifetime: ServerAccountScopeLifetime | null;
}> {
  const pageAuthority = React.useContext(UsageWidgetPageAuthorityContext);
  const focusedAuthority = useActiveServerAccountScopeLifetime(pageAuthority === undefined);
  const lifetime = pageAuthority === undefined ? focusedAuthority : pageAuthority;
  const viewer = lifetime?.scope;
  const settled = React.useRef(onSettled);
  settled.current = onSettled;
  const approvals = useActionApprovalContinuation({
    scopeKey: JSON.stringify([viewer?.serverId ?? null, viewer?.accountId ?? null]),
    serverId: viewer?.serverId ?? '',
    onExecuted: () => settled.current(),
  });
  const requestApproval = React.useRef(approvals.requestApproval);
  requestApproval.current = approvals.requestApproval;
  const [controller, setController] =
    React.useState<UsageCoachController | null>(null);
  React.useEffect(() => {
    if (!lifetime) {
      setController(null);
      return;
    }
    const created = createUsageCoachController({
      lifetime,
      onSettled: () => settled.current(),
      onApproval: (registration) => requestApproval.current(registration),
    });
    setController(created);
    return () => created.dispose();
  }, [lifetime]);
  const subscribe = React.useCallback(
    (listener: () => void) => controller?.subscribe(listener) ?? (() => {}),
    [controller],
  );
  const read = React.useCallback(
    () => controller?.getSnapshot() ?? EMPTY_SNAPSHOT,
    [controller],
  );
  const snapshot = React.useSyncExternalStore(subscribe, read, read);
  return { controller, snapshot, lifetime };
}

/** A finding's own outcome line: a failed Action says so (announced), a waiting approval says it is waiting. */
function CoachNotice(props: Readonly<
  | { kind: 'error'; error: NonNullable<UsageCoachSnapshot['error']>; testID: string }
  | { kind: 'pending'; message: string; testID?: string }
>) {
  const { theme } = useUnistyles();
  if (props.kind === 'pending') {
    return <NoticeLine testID={props.testID ?? 'usage-coach-approval-pending'} iconName="info"
      iconColor={theme.colors.text.secondary} title={props.message} />;
  }
  const { failure } = props.error;
  if (isActionApprovalDeclinedErrorCode(failure.errorCode)) return null;
  const messageKey = readUsageCoachFailureMessage(props.error);
  const fallbackMessage = t(messageKey);
  const presentation = presentActionExecutionFailure(failure, fallbackMessage);
  const reason = messageKey === 'usage.board.coach.undoConflict' ? fallbackMessage : presentation.reason;
  return (
    <View>
      <View accessibilityRole="alert">
        <NoticeLine testID={props.testID} iconName="warning" wrap
          iconColor={theme.colors.state.danger.foreground} title={reason} />
      </View>
      <TechnicalDetailsDisclosure title={t('approvals.technicalDetails')}
        testID={`${props.testID}.technicalDetails`} lines={presentation.technicalDetails} />
    </View>
  );
}

/**
 * Coach: each evidence-backed finding with what was seen, how complete it is and, only where an owner
 * admitted one, its Apply and exact Undo. Insufficient evidence is a visible result, never a finding.
 */
export function UsageCoachWidget(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const presentation = useWidgetPresentation();
  const coach = props.slice.coach;
  const { refresh } = props.model;
  const { controller, snapshot, lifetime } = useUsageCoachController(refresh);
  const openNewSession = useOpenNewSession();
  // Anywhere but its own view (size Large) the Coach is a glance: up to three findings, the rest of
  // the Coach (hidden, checks, digest, preferences) stays on the Coach view.
  const glance = isUsageCoachGlance(presentation);
  const strip = isUsageCoachStrip(presentation);
  const activeScope = useActiveServerAccountScope(props.serverId);
  const hasPools = useStorage(
    state => areServerAccountScopesEqual(state.profileScope, activeScope)
      && state.profile.connectedAccountGroupsV4.length > 0,
    { profileScope: true, profile: ['connectedAccountGroupsV4'] },
  );
  const pooledValueDetails = hasPools && !glance
    ? <UsagePooledValueDetails value={props.slice.planInsights?.pooledUnusedValue} testID={`${props.testID}.pooledValueDetails`} />
    : null;
  const coachState = readUsageCoachState(props.slice);
  const phone = useDeviceType() === 'phone';
  const [category, setCategory] = React.useState<UsageCoachCategory | null>(null);
  const [order, setOrder] = React.useState<UsageCoachOrder>('urgent');
  const reading = coachState === 'reading';
  // Every sentence in the card takes the row's own subtitle size, as the digest beside them does.
  const { fontSize, lineHeight } = usePageRowMetrics('list').subtitle;
  const prose = { fontSize, lineHeight };
  const failed = coachState === 'failed';
  // When a read's coverage names no count, the period's own Sessions read is the same fact the Overview shows.
  // Preferences are rare: a quiet disclosure after the findings, never a bar above them (lab d2coach).
  const configuration = <UsagePlanDisclosure title={t('usage.board.coach.configure')} testID={`${props.testID}.configure`}>
    <Text style={[styles.quiet, prose]}>{t('usage.board.coach.checksDescription')}</Text>
    <UsageCoachSettingsGroup serverId={props.serverId} testID={`${props.testID}.preferences`} />
  </UsagePlanDisclosure>;
  // Snoozed advice comes back on the open page the moment its snooze ends.
  const snoozeEnds = React.useMemo(() => (coach?.findings ?? []).flatMap(({ state }) =>
    state.snoozedUntilMs === null ? [] : [{ atMs: state.snoozedUntilMs, countdown: false }]), [coach?.findings]);
  const nowMs = useUsagePlansNowMs(snoozeEnds);
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(
    coach && !failed ? t('usage.board.coach.caption', { checks: coach.evaluations.filter(row => row.status !== 'disabled').length }) : null,
    period,
  ));
  // A failed evidence read is said once, as not read; checks evaluated over it would claim there was too little work.
  if (failed)
    return (
      <View style={styles.body}>
        <UsageBodyReadFailed slice={props.slice} sources={USAGE_COACH_COVERAGE_SOURCES} onRetry={refresh} testID={props.testID} />
        {configuration}
        {pooledValueDetails}
      </View>
    );
  if (!coach)
    return (
      <View style={styles.body}>
          {reading ? <UsageBodyReading testID={`${props.testID}.loading`} shape={COACH_READING_SHAPE} /> :
            <UsageBodyInsufficient
              testID={`${props.testID}.unavailable`}
              title={t('usage.board.coach.unavailableTitle')}
            />}
          {configuration}
          {pooledValueDetails}
          <UsageCoverageLine
            slice={props.slice}
            sources={USAGE_COACH_COVERAGE_SOURCES}
            onRetry={refresh}
            testID={`${props.testID}.coverage`}
          />
      </View>
    );
  const { visible, suppressed, appliedOnly } = projectUsageCoachFindings(coach.findings, snapshot, nowMs);
  const insufficient = coach.evaluations.filter(
    (
      row,
    ): row is Extract<
      UsageCoachConceptEvaluation,
      { status: 'insufficient_evidence' }
    > => row.status === 'insufficient_evidence',
  );
  const clear = coach.evaluations.filter((row) => row.status === 'no_finding');
  const disabled = coach.evaluations.filter(row => row.status === 'disabled');
  // What the checks found, as one row of facts (lab d2coach "This week"). Savings are never summed:
  // overlapping estimates would double count, so the band counts findings and checks only.
  const checked = coach.evaluations.length - disabled.length;
  const firstUse = insufficient.length > 0 && insufficient.length === checked;
  // The band holds only what is known (owner ruling 11-13: unknown is never the lead row). Listed findings are
  // counted from the list itself, even while another source still reads; an unread check is not one that needs
  // more evidence, and an unknown session count leaves the band rather than standing in it as a dash.
  const sessionsChecked = reading ? undefined : countUsageCheckedSessions(coach.sessionCoverage);
  const summary = [
    // The findings are listed below and count themselves; a figure over them repeated the list's length (82F N6). With
    // none, the empty or first-use line says so, so an unknown count takes no slot (USAGE-DESIGN-PASS-57 #13).
    // How many sessions were read and how many checks wait for evidence are method, said once inside Show all checks:
    // at rest they grew the band from one fact to three as the reads landed, and the phone showed what the desktop did
    // not (82D Coach).
    ...(disabled.length ? [{ key: 'disabled', label: t('usage.board.coach.summaryOff'), value: disabled.length }] : []),
  ];
  // On Overview the Coach is a strip of up to three findings (lab wgusage-CD); its own view lists all.
  const counts = new Map(USAGE_COACH_CATEGORIES.map(id => [id, visible.filter(finding => readUsageCoachCategory(finding) === id).length]));
  const categories = USAGE_COACH_CATEGORIES.filter(id => counts.get(id));
  // A kind whose last finding left has nothing to filter to, so the list is whole again.
  const picked = category !== null && counts.get(category) ? category : null;
  const ordered = orderUsageCoachFindings(visible, glance ? 'urgent' : order);
  const shown = glance ? ordered.slice(0, STRIP_FINDINGS)
    : picked === null ? ordered : ordered.filter(finding => readUsageCoachCategory(finding) === picked);
  // One kind, or one finding, has nothing to choose between.
  const tools = glance || visible.length < 2 ? null : (
    <View style={styles.tools} testID={`${props.testID}.tools`}>
      {categories.length > 1 ? <View style={styles.toolsFilter}><SegmentedTabBar<UsageCoachCategory | 'all'> compact role="radiogroup"
        segmentSizing="content" overflow="scroll" accessibilityLabel={t('usage.board.coach.filterLabel')} testIDPrefix={`${props.testID}.category`}
        tabs={[{ id: 'all', label: t('usage.board.coach.categoryAll'), count: String(visible.length) },
          ...categories.map(id => ({ id, label: t(`usage.board.coach.category_${id}`), count: String(counts.get(id)) }))]}
        activeTabId={picked ?? 'all'} onSelectTab={id => setCategory(id === 'all' ? null : id)} /></View> : <View style={styles.toolsFilter} />}
      {phone ? null : <PolicyValueSelect testID={`${props.testID}.order`} label={t('usage.board.coach.sortLabel')}
        value={`${t('usage.board.coach.sortLabel')}: ${t(`usage.board.coach.sort_${order}`)}`} selectedId={order}
        choices={(['urgent', 'saving'] as const).map(id => ({ id, title: t(`usage.board.coach.sort_${id}`) }))}
        onSelect={id => setOrder(id === 'saving' ? 'saving' : 'urgent')} />}
    </View>
  );
  const allowanceLifetime = lifetime && areServerProfileIdentifiersEquivalent(props.serverId, lifetime.scope.serverId)
    ? lifetime : undefined;
  const appliedFinding = (finding: UsageCoachFinding) =>
    snapshot.applied.find(entry => entry.evidenceKey === finding.evidenceKey) ?? null;
  const allowanceScopeFor = (finding: UsageCoachFinding, applied: UsageCoachAppliedEntry | null) =>
    finding.allowance && !applied && !(controller && canApplyUsageCoachFinding(finding, applied))
      ? allowanceLifetime : undefined;
  const readsAllowanceSessions = shown.some(finding => allowanceScopeFor(finding, appliedFinding(finding)));
  const row = (finding: UsageCoachFinding) => {
    const applied = appliedFinding(finding);
    return (
      <UsageCoachFindingRow
        key={finding.evidenceKey}
        finding={finding}
        layout={strip ? 'card' : 'row'}
        evaluationAsOfMs={coach.asOfMs}
        applied={applied}
        controller={controller}
        snapshot={snapshot}
        allowanceLifetime={allowanceScopeFor(finding, applied)}
        query={props.slice.requestedQuery}
        slice={finding.allowance ? props.slice : undefined}
        refresh={refresh}
        serverId={props.serverId}
        testID={`${props.testID}.finding.${finding.detectorId}`}
      />
    );
  };
  return (
    <View style={styles.body} testID={`${props.testID}.coach`}>
        {/* The facts band belongs to the Coach view; the Overview strip is the findings alone (lab wgusage-CD). */}
        {glance || summary.length === 0 ? null : <UsageCoachSummaryBand facts={summary} testID={`${props.testID}.summary`} />}
        {visible.length === 0 && appliedOnly.length === 0 ? (
          reading ? <UsageBodyReading testID={`${props.testID}.loading`} shape={COACH_READING_SHAPE} /> :
          firstUse ? <UsageBodyInsufficient
            testID={`${props.testID}.empty`}
            replacesContent={false}
            title={t('usage.board.coach.firstUseTitle')}
            {...(glance ? {} : { reason: t(coach.sessionCoverage?.selected ? 'usage.board.coach.workedReason' : 'usage.board.coach.firstUseReason'),
              action: { label: t('usage.board.coach.firstUseAction'), onPress: () => openNewSession() } })}
          /> :
          <SurfaceStateCard
            testID={`${props.testID}.empty`}
            kind="empty"
            layout="inline"
            size="line"
            title={t('usage.board.coach.emptyTitle')}
            // "Every check ran" is only true when none is waiting for evidence. The Coach view's facts band already
            // counts the checks that need more evidence, so only the Overview strip (no band) says it here.
            reason={insufficient.length
              ? glance ? t('usage.board.coach.insufficientCount', { count: insufficient.length }) : undefined
              : t('usage.board.coach.emptyReason')}
          />
        ) : null}
        {tools}
        {/* No findings, no container: an empty one still takes the body's row gap, which grew the reading state past its settled height. */}
        {shown.length > 0 || (!glance && appliedOnly.length > 0) ? <UsageCoachAllowanceSessionScope
          lifetime={readsAllowanceSessions ? allowanceLifetime : undefined}>
          <View style={strip ? styles.strip : styles.list}>
            {strip ? shown.map((finding, index) => <React.Fragment key={finding.evidenceKey}>
              {index > 0 ? <View style={styles.stripRule} /> : null}
              {row(finding)}
            </React.Fragment>) : shown.map(row)}
            {glance ? null : appliedOnly.filter(({ finding }) => picked === null || readUsageCoachCategory(finding) === picked)
              .map((entry) => row(entry.finding))}
          </View>
        </UsageCoachAllowanceSessionScope> : null}
        {glance && visible.length > shown.length ? <Text style={[styles.quiet, prose]}>
          {t('usage.board.coach.moreFindings', { count: visible.length - shown.length })}</Text> : null}
        {!glance && suppressed.length ? <UsagePlanDisclosure testID={`${props.testID}.hidden`}
          title={t('usage.board.coach.hiddenFindings', { count: suppressed.length })}>
          {suppressed.map(hidden => {
            const { finding, snoozedUntilMs } = hidden;
            return <View key={finding.evidenceKey} style={styles.hiddenRow}>
              <Icon name={DETECTOR_GLYPHS[finding.detectorId]} size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />
              <View style={styles.hiddenText}>
                <Text style={styles.checkName} numberOfLines={2}>{coachFindingTitle(finding)}</Text>
                <Text style={[styles.quiet, prose]}>{snoozedUntilMs !== null
                  ? t('usage.board.coach.hiddenSnoozed', { time: formatAsOfTime(snoozedUntilMs) })
                  : t('usage.board.coach.hiddenDismissed')}</Text>
                {snapshot.error?.evidenceKey === finding.evidenceKey ? <CoachNotice kind="error"
                  testID={`${props.testID}.hidden.${finding.detectorId}.error`} error={snapshot.error} /> : null}
              </View>
              <RoundButton size="small" display="secondary" testID={`${props.testID}.hidden.${finding.detectorId}.restore`}
                title={t('common.restore')} disabled={!controller || snapshot.retired || snapshot.pending.some(row => row.evidenceKey === finding.evidenceKey)}
                action={async () => {
                  if (!controller) return;
                  await restoreUsageCoachFinding(controller, props.query, hidden);
                }} />
              {snapshot.approval?.evidenceKey === finding.evidenceKey ? <CoachNotice kind="pending" message={t('usage.board.coach.approvalPending')} /> : null}
            </View>;
          })}
        </UsagePlanDisclosure> : null}
        {!glance && insufficient.length + clear.length > 0 ? (
          <UsageCoachChecks
            insufficient={insufficient}
            clear={clear}
            reading={reading}
            facts={[
              ...(sessionsChecked !== undefined ? [`${t('usage.board.coach.summarySessions')} ${formatWithCachedNumberFormatter(sessionsChecked, undefined)}${period ? ` · ${period}` : ''}`] : []),
              ...(!reading && insufficient.length ? [`${t('usage.board.coach.summaryNeedEvidence')} ${insufficient.length}`] : []),
            ].join(' · ')}
            testID={`${props.testID}.checks`}
          />
        ) : null}
        {!glance && coach.digestSuggestion ? (
          <UsageCoachDigestSuggestionRow
            key={coach.digestSuggestion.queryKey}
            suggestion={coach.digestSuggestion}
            controller={controller}
            snapshot={snapshot}
            serverId={props.serverId}
            testID={`${props.testID}.digest`}
          />
        ) : null}
        {glance ? null : configuration}
        {pooledValueDetails}
        <UsageCoverageLine
          slice={props.slice}
          sources={USAGE_COACH_COVERAGE_SOURCES}
          onRetry={refresh}
          testID={`${props.testID}.coverage`}
        />
    </View>
  );
}

/** The suggestion chooses no cadence or destination; the existing trigger editor owns those choices. */
function UsageCoachDigestSuggestionRow(props: Readonly<{
  suggestion: UsageCoachDigestSuggestion;
  controller: UsageCoachController | null;
  snapshot: UsageCoachSnapshot;
  serverId: string;
  testID: string;
}>) {
  const router = useRouter();
  const metrics = usePageRowMetrics('list');
  const anchorRef = React.useRef<View>(null);
  const [editing, setEditing] = React.useState(false);
  const [project, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(null);
  const { suggestion, controller, snapshot } = props;
  const pending = snapshot.pending.some(row => row.evidenceKey === suggestion.queryKey);
  const approval = snapshot.approval?.evidenceKey === suggestion.queryKey ? snapshot.approval : null;
  const error = snapshot.error?.evidenceKey === suggestion.queryKey ? snapshot.error : null;
  const created = snapshot.digest?.queryKey === suggestion.queryKey ? snapshot.digest.result : null;
  const canConfigure = controller !== null && !snapshot.retired && !pending;
  const commands = useCurrentUiContextLocalCommands([
    ...(!created && canConfigure ? [{ key: 'configure', title: t('usage.board.coach.digestConfigure'),
      invoke: () => setEditing(true) }] : []),
    ...(editing ? [{ key: 'close', title: `${t('usage.board.coach.digestTitle')}: ${t('common.close')}`,
      invoke: () => setEditing(false) }] : []),
    ...(approval ? [{ key: 'approval', title: t('detailPages.approval.requestTitle'), invoke: () => {
      router.push(`/inbox/approvals/${encodeURIComponent(approval.request.artifactId)}?serverId=${encodeURIComponent(props.serverId)}`);
    } }] : []),
    ...(approval || created ? [{ key: 'manage', title: t('automations.pluralEditor.triggersTitle'), invoke: () => {
      router.push(resolveTriggerEditorHref({ serverId: props.serverId,
        ...(created ? { automationId: created.set.automationId, scopeSessionId: created.set.scopeSessionId } : {}) }));
    } }] : []),
  ], { contextKey: suggestion.queryKey });
  const subtitle = { fontSize: metrics.subtitle.fontSize, lineHeight: metrics.subtitle.lineHeight };
  // The digest's name is a row title like "Show all checks" and "Configure checks" beside it: one metric (VISUAL-344 D17).
  const rowTitle = { fontSize: metrics.title.fontSize, lineHeight: metrics.title.lineHeight };
  return (
    // A quiet offer on one line beside its action, not a second section inside the widget (QA-V F19).
    <View style={styles.digest} testID={props.testID} accessibilityState={{ busy: pending }}>
      <View style={styles.digestText}>
        <Text style={[styles.checkName, rowTitle]} accessibilityRole="header">{t('usage.board.coach.digestTitle')}</Text>
        <Text style={[styles.quiet, subtitle]}>{t('usage.board.coach.digestDescription', {
          duration: formatUsageLookbackPeriod(suggestion.lookbackMs),
        })}</Text>
      </View>
      {approval ? (
        <View style={styles.appliedRow}>
          <RoundButton size="small" display="secondary" title={t('detailPages.approval.requestTitle')}
            testID={`${props.testID}.approval`} onPress={() => { void commands.invoke('approval'); }} />
          <RoundButton size="small" display="secondary" title={t('automations.pluralEditor.triggersTitle')}
            testID={`${props.testID}.manage`} onPress={() => { void commands.invoke('manage'); }} />
        </View>
      ) : null}
      {error && !editing ? <CoachNotice kind="error" testID={`${props.testID}.error`} error={error} /> : null}
      {created ? (
        <View style={styles.appliedRow}>
          <Text style={[styles.applied, subtitle]}>{t('usage.board.coach.digestCreated')}</Text>
          <RoundButton size="small" display="secondary" title={t('automations.pluralEditor.triggersTitle')}
            testID={`${props.testID}.manage`} onPress={() => { void commands.invoke('manage'); }} />
        </View>
      ) : (
        <View ref={anchorRef} style={styles.appliedRow}>
          <RoundButton size="small" display="secondary" title={t('usage.board.coach.digestConfigure')}
            testID={`${props.testID}.configure`} disabled={!canConfigure}
            onPress={() => { void commands.invoke('configure'); }} />
        </View>
      )}
      {editing ? (
        <TriggerPopover anchorRef={anchorRef} onRequestClose={() => setEditing(false)}
          currentUiContextCommandScope={`${props.testID}.editor`}
          testID={`${props.testID}.editor`} whenKinds={['schedule']} sessionId={null} initial={null}
          workflowOptions={[]} showThen={false} newTitle={t('usage.board.coach.digestTitle')}
          submitLabel={t('usage.board.coach.digestCreate')} serverId={props.serverId} machineId={project?.machineId}
          hostComplete={project !== null && controller !== null && !snapshot.retired}
          setRows={<TriggerRunsOnRow target={project} onChange={setProject} testID={`${props.testID}.project`}
            currentUiContextCommandScope={`${props.testID}.project`}
            copyOnceScheduleWarning
            description={t('workflows.triggers.editor.runsOnDescription')} />}
          onSubmit={async (_value, write, context) => {
            if (!controller || !project || write.trigger?.kind !== 'schedule') throw new Error(t('usage.board.coach.actionFailed'));
            const result = await controller.createDigest(suggestion, project, write.trigger, context);
            if (!result.ok) {
              if (!isActionApprovalDeclinedErrorCode(result.errorCode)) {
                alertActionExecutionFailure(result, readUsageCoachDigestFailureOptions(result));
              }
              return false;
            }
            setEditing(false);
          }}
        />
      ) : null}
    </View>
  );
}

function UsageCoachSummaryBand(props: Readonly<{ facts: readonly Readonly<{ key: string; label: string; value: number | string; caption?: string }>[]; testID: string }>) {
  const chartTheme = useUsagePluginTheme();
  return (
    <View style={styles.band} testID={props.testID}>
      {props.facts.map(fact => (
        <View key={fact.key} style={styles.bandFact}>
          <HappierDataMetric theme={chartTheme} size="stat" showLabel label={fact.label} value={fact.value}
            {...(fact.caption ? { caption: fact.caption } : {})} testID={`${props.testID}.${fact.key}`} />
        </View>
      ))}
    </View>
  );
}

/** A finding's next step when it is a decision the person makes elsewhere: one navigation row, also a page command. */
function UsageCoachNextStep(props: Readonly<{ detectorId: 'approval_friction' | 'unused_allowance'; testID: string }>) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const openNewSession = useOpenNewSession();
  const [title, icon, open] = props.detectorId === 'approval_friction'
    ? [t('usage.board.coach.nextStep_approval_friction'), 'shield-check' as const,
      () => router.push(SETTINGS_ROUTES.permissions as Parameters<typeof router.push>[0])] as const
    : [t('usage.board.coach.firstUseAction'), 'plus' as const, () => openNewSession()] as const;
  const commands = useCurrentUiContextLocalCommands([{ key: 'open', title, invoke: () => { open(); return true; } }]);
  return <Item testID={props.testID} title={title} icon={<Icon name={icon} size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
    onPress={() => { void commands.invoke('open'); }} />;
}

/** The MCP server a finding's remedy acts on, by the name its settings page shows; null while it can't be read. */
function UsageCoachMcpServerName(props: Readonly<{ homeServerId: string; mcpServerId: string;
  children: (name: string | null) => React.ReactNode }>) {
  const catalog = useMcpServerCatalogForServer(props.homeServerId);
  const server = catalog.value?.servers.find(entry => entry.id === props.mcpServerId);
  return props.children(server ? mcpServerDisplayName(server) : null);
}

/** The plan an allowance finding speaks about, by the name Limits gives it, and when its window resets. */
function UsageCoachAllowancePlan(props: Readonly<{ allowance: NonNullable<UsageCoachFinding['allowance']>; slice: UsageBodyProps['slice'];
  refresh: UsageBodyProps['model']['refresh']; children: (name: string | null, reset: string | null, upcoming: boolean) => React.ReactNode }>) {
  const { account: { service, accountId }, resetAtMs } = props.allowance;
  const { projection, nameOf, nowMs } = useUsagePlans(props.slice, props.refresh);
  const account = projection.accounts.find(entry => entry.key === accountKeyOf(service, accountId));
  return props.children(account ? nameOf(account).title : null, formatPlanCountdown(resetAtMs, nowMs), resetAtMs > nowMs);
}

function canApplyUsageCoachFinding(finding: UsageCoachFinding, applied: UsageCoachAppliedEntry | null) {
  return finding.action !== null && finding.remedy !== null && finding.currentness === 'current'
    && (!applied || applied.undone);
}

const UsageCoachFindingRow = React.memo(function UsageCoachFindingRow(
  props: Readonly<{
    finding: UsageCoachFinding;
    /** `row` lists findings (the Coach view); `card` is one of the Overview strip's columns. */
    layout: 'row' | 'card';
    /** The evaluation's own read time, which the page header already says ("As of …"). */
    evaluationAsOfMs: number | null;
    applied: UsageCoachAppliedEntry | null;
    controller: UsageCoachController | null;
    snapshot: UsageCoachSnapshot;
    allowanceLifetime?: ServerAccountScopeLifetime;
    query: UsageBodyProps['query'];
    /** Only a finding about a plan reads the page's plans. */
    slice?: UsageBodyProps['slice'];
    refresh: UsageBodyProps['model']['refresh'];
    serverId: string;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const metrics = usePageRowMetrics('standard');
  const presentation = useWidgetPresentation();
  // Until the frame measures the body, a full-width cell is already wide, so the row is drawn at its final shape
  // (trend in place) on first paint and never settles when the measurement lands (R141).
  const phone = useDeviceType() === 'phone';
  const measuredWidth = presentation?.geometry?.width;
  const wide = props.layout === 'row' && (measuredWidth !== undefined ? measuredWidth >= 560
    : presentation?.footprint?.width === 'full' && !phone);
  const { finding, applied, controller, snapshot } = props;
  const pending = snapshot.pending.some(
    (row) => row.evidenceKey === finding.evidenceKey,
  );
  const error =
    snapshot.error?.evidenceKey === finding.evidenceKey ? snapshot.error : null;
  const approval = snapshot.approval?.evidenceKey === finding.evidenceKey;
  const title = coachFindingTitle(finding);
  const [optionsOpen, setOptionsOpen] = React.useState(false);
  const toggleOptions = useUsageDisclosureCommand(t('usage.board.coach.findingOptions', { title }), optionsOpen,
    () => setOptionsOpen(value => !value), controller !== null);
  const comparison = finding.modelComparison;
  const qualifiedModel = comparison ? [t('usage.board.coach.modelQualified', {
    model: usageDimensionLabel('model', comparison.modelId), candidate: usageDimensionLabel('model', comparison.candidateModelId),
    cost: formatUsageCost(comparison.modelCost, comparison.currency),
    candidateCost: formatUsageCost(comparison.candidateCost, comparison.currency),
    provider: `${usageDimensionLabel('model', comparison.modelId)}: ${formatModelResponseSource(comparison.modelResponseSource)}; ${usageDimensionLabel('model', comparison.candidateModelId)}: ${formatModelResponseSource(comparison.candidateResponseSource)}`,
  }), t('usage.board.coach.modelN1Cache')].join(' ') : null;
  // The finding's line is what was measured (lab d2coach-A: kind, headline, one line, value, action). How it
  // was established (observation count, coverage, an older reading's time) is method, said under Why.
  // An older reading's time is said on the line only when it differs from the page's own "As of" (USAGE-ACCEPT #9).
  const ownAsOf = finding.asOfMs === null ? null : formatAsOfTime(finding.asOfMs);
  const pageAsOf = props.evaluationAsOfMs === null ? null : formatAsOfTime(props.evaluationAsOfMs);
  const lineMeasurements = finding.measurements
    .filter(measurement => measurement.unit !== 'currency' || measurement.value !== 0)
    .slice(0, COACH_LINE_MEASUREMENTS);
  // A remedy for one MCP server names it, in place of a count of one that only repeats the title (lab ucoach-C: the
  // body names where).
  const mcpServerId = finding.remedy?.kind === 'mcp_binding' ? finding.remedy.serverId : null;
  const evidenceLine = (subjectName: string | null, reset: string | null = null, upcoming = false) => [
    ...(subjectName === null ? [] : [subjectName]),
    ...lineMeasurements.filter(measurement => subjectName === null || measurement.metric !== 'unused_mcp_bindings' || measurement.value !== 1)
      .map(measurement => measurement.metric === 'unused_allowance_share' && upcoming && reset
        ? t('usage.board.coach.allowanceForecast', { percent: formatMeasurementValue(measurement), time: reset })
        : formatMeasurement(measurement)),
    ...(reset === null || upcoming ? [] : [reset]),
    ...(finding.currentness === 'stale' && ownAsOf !== null && ownAsOf !== pageAsOf
      ? [t('surfaceState.asOf', { time: ownAsOf })]
      : []),
  ].join(' · ');
  const evidence = evidenceLine(null);
  const method = [
    t('usage.board.coach.evidenceLine', {
      count: finding.evidence.length,
      coverage: t(`usage.board.coach.coverage_${finding.coverage}`),
    }),
    ...(finding.currentness !== 'stale' && finding.asOfMs !== null
      ? [t('surfaceState.asOf', { time: formatAsOfTime(finding.asOfMs) })]
      : []),
  ].join(' · ');
  const estimate = finding.estimate;
  const estimateValue = estimate
    ? estimate.unit === 'currency'
      ? formatUsageCost(estimate.value, estimate.currency ?? 'USD')
      : formatAppDataBytes(estimate.value, { kind: 'storage' })
    : null;
  const withEstimateDetail = (visual: React.ReactNode) => estimate && estimateValue
    && !estimateValue.includes(formatHappierDataExactValue(estimate.value, getAppFormattingLocale()))
    ? <ChartDatum testID={`${props.testID}.estimate.detail`} datum={{ label: t(`usage.board.coach.estimate_${estimate.kind}`, { value: '' }),
      value: formatExactCoachValue(estimate.value, estimate.unit, estimate.currency),
      subtitle: [t(`usage.board.coach.method_${estimate.method}`), ...estimate.assumptions].join(' · ') }}>{visual}</ChartDatum> : visual;
  const withModelDetail = (visual: React.ReactNode) => comparison && [comparison.modelCost, comparison.candidateCost].some(value =>
    !formatUsageCost(value, comparison.currency).includes(formatHappierDataExactValue(value, getAppFormattingLocale())))
    ? <ChartDatum testID={`${props.testID}.model.detail`} datum={{ label: title,
      value: `${usageDimensionLabel('model', comparison.modelId)}: ${formatExactCoachValue(comparison.modelCost, 'currency', comparison.currency)} · ${usageDimensionLabel('model', comparison.candidateModelId)}: ${formatExactCoachValue(comparison.candidateCost, 'currency', comparison.currency)}`,
      subtitle: qualifiedModel ?? undefined }}>{visual}</ChartDatum> : visual;
  const canApply = canApplyUsageCoachFinding(finding, applied);
  const glyphColor =
    finding.severity === 'warning'
      ? theme.colors.state.warning.foreground
      : theme.colors.text.secondary;
  const text = (size: 'title' | 'subtitle') => ({
    fontSize: metrics[size].fontSize,
    lineHeight: metrics[size].lineHeight,
  });
  const evidenceText = (line: string) => <Text style={[styles.evidence, text('subtitle')]} testID={`${props.testID}.meta`}>{line}</Text>;
  const evidenceInk = finding.allowance && props.slice
    ? <UsageCoachAllowancePlan allowance={finding.allowance} slice={props.slice} refresh={props.refresh}>
      {(name, reset, upcoming) => evidenceText(evidenceLine(name, reset, upcoming))}
    </UsageCoachAllowancePlan>
    : mcpServerId === null ? evidenceText(evidence)
    : <UsageCoachMcpServerName homeServerId={props.serverId} mcpServerId={mcpServerId}>
      {name => evidenceText(evidenceLine(name))}
    </UsageCoachMcpServerName>;
  const action =
    canApply && controller ? (
      <RoundButton
        size="small"
        display="secondary"
        testID={`${props.testID}.apply`}
        title={remedyLabel(finding.remedy!)}
        disabled={pending}
        action={() => controller.apply(props.query, finding)}
      />
    ) : applied && !applied.undone && applied.result.reversal && controller ? (
      <View style={styles.appliedRow}>
        <Icon
          name="check"
          size={ICON_SIZE.sm}
          color={theme.colors.state.success.foreground}
        />
        <Text style={[styles.applied, text('subtitle')]}>
          {appliedLabel(applied)}
        </Text>
        <RoundButton
          size="small"
          display="secondary"
          testID={`${props.testID}.undo`}
          title={t('usage.board.coach.undo')}
          disabled={pending}
          action={() => controller.undo(finding.evidenceKey)}
        />
      </View>
    ) : applied ? (
      <View style={styles.appliedRow}>
        <Icon
          name="check"
          size={ICON_SIZE.sm}
          color={theme.colors.text.secondary}
        />
        <Text style={[styles.applied, text('subtitle')]}>
          {appliedLabel(applied)}
        </Text>
      </View>
    ) : null;
  return (
    <View
      style={[styles.row, wide ? styles.rowWide : null, props.layout === 'card' ? styles.card : null]}
      testID={props.testID}
      accessibilityState={{ busy: pending }}
    >
      <View
        style={styles.glyph}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Icon
          name={DETECTOR_GLYPHS[finding.detectorId]}
          size={ICON_SIZE.md}
          color={glyphColor}
        />
      </View>
      <View style={styles.main}>
        {/* The kind of check stands above what it found (lab d2coach-A). */}
        <Text style={[styles.quiet, text('subtitle')]} testID={`${props.testID}.kind`}>{t(`usage.board.coach.detector_${finding.detectorId}`)}</Text>
        <Text style={[styles.title, text('title')]} accessibilityRole="header">
          {title}
        </Text>
        {qualifiedModel ? withModelDetail(<Text style={[styles.evidence, text('subtitle')]}>{qualifiedModel}</Text>) : null}
        {evidence ? lineMeasurements.some(measurementHidesPrecision)
          ? <ChartDatum testID={`${props.testID}.meta.detail`} datum={{ label: title,
            value: lineMeasurements.map(measurement => formatMeasurement(measurement, 'exact')).join(' · '),
            subtitle: method }}>{evidenceInk}</ChartDatum> : evidenceInk : null}
        {/* A narrow row keeps its trend under the measured line (lab d2coach-P); the Overview strip stays text. */}
        {!wide && props.layout === 'row' ? <UsageCoachFindingTrend finding={finding} layout="below" testID={`${props.testID}.trend`} /> : null}
        {finding.allowance && props.allowanceLifetime
          ? <UsageCoachAllowanceSessions allowance={finding.allowance} lifetime={props.allowanceLifetime}
            testID={`${props.testID}.sessions`} /> : null}
        {/* These have no Apply by design: the next step is the page where the person decides it. */}
        {(finding.detectorId === 'approval_friction' || finding.detectorId === 'unused_allowance') && !action
          ? <UsageCoachNextStep detectorId={finding.detectorId} testID={`${props.testID}.nextStep`} /> : null}
        <UsagePlanDisclosure dependency title={t('usage.board.coach.why')} testID={`${props.testID}.why`}>
        <View testID={`${props.testID}.evidence`} style={styles.why}>
          {/* What it means and what to do, then where that comes from. The figures and how they were measured wait in the fold. */}
          {finding.basis.limitations.map((limitation, index) => <Text key={index} style={[styles.evidence, text('subtitle')]}>{limitation}</Text>)}
          {finding.basis.advice.map((advice, index) => <Text key={index} style={[styles.evidence, text('subtitle')]}>{advice}</Text>)}
          {estimate?.assumptions.map((assumption, index) => <Text key={index} style={[styles.quiet, text('subtitle')]}>{assumption}</Text>)}
          {finding.basis.citations.length ? <Text style={[styles.whyHeading, text('subtitle')]}>{t('usage.board.coach.citationsTitle')}</Text> : null}
          {finding.basis.citations.map(citation => <HappierPressable key={citation.url} accessibilityRole="link"
            accessibilityLabel={`${citation.url}, ${t(`usage.board.coach.citation_${citation.sourceKind}`)}, ${citation.asOf}`} onPress={() => { void openExternalUrl(citation.url); }}>
            <Text style={text('subtitle')} numberOfLines={1}>
              <Text style={styles.link}>{readCitationHost(citation.url)}</Text>
              <Text style={styles.quiet}>{` · ${t(`usage.board.coach.citation_${citation.sourceKind}`)} · ${citation.asOf}`}</Text>
            </Text>
          </HappierPressable>)}
          <UsagePlanDisclosure testID={`${props.testID}.evidence.diagnostics`} title={t('usage.board.coach.methodTitle')}>
            <UsageCoachFindingMethod finding={finding} line={method} textStyle={text('subtitle')} testID={`${props.testID}.evidence`}>
              <View testID={`${props.testID}.evidence.measurements`}>
                {finding.measurements.map((measurement, index) => {
                  const visual = <Text style={[styles.evidence, text('subtitle')]}>{formatMeasurement(measurement)}</Text>;
                  return measurementHidesPrecision(measurement) ? <ChartDatum key={index} testID={`${props.testID}.measurement.${index}.detail`}
                    datum={{ label: coachMetricLabel(measurement), value: formatMeasurement(measurement, 'exact') }}>{visual}</ChartDatum>
                    : <React.Fragment key={index}>{visual}</React.Fragment>;
                })}
              </View>
            </UsageCoachFindingMethod>
          </UsagePlanDisclosure>
        </View>
        </UsagePlanDisclosure>
        {!wide && estimate && estimateValue ? (
          withEstimateDetail(<Text style={[styles.estimate, text('subtitle')]}>
            {t(`usage.board.coach.estimate_${estimate.kind}`, {
              value: estimateValue,
            })}
            <Text
              style={styles.quiet}
            >{` · ${t(`usage.board.coach.method_${estimate.method}`)}`}</Text>
          </Text>)
        ) : null}
        {approval ? <CoachNotice kind="pending" message={t('usage.board.coach.approvalPending')} /> : null}
        {error ? (
          <CoachNotice
            kind="error"
            testID={`${props.testID}.error`}
            error={error}
          />
        ) : null}
        {wide ? null : <View style={styles.actionsBelow}>{action}</View>}
      </View>
      {/* Wide rows read across: what was found · what was measured · what it costs · what to do (lab d2coach-A). */}
      {wide ? <UsageCoachFindingTrend finding={finding} layout="side" testID={`${props.testID}.trend`} /> : null}
      {/* Without an estimate the column stays empty (it keeps the row's columns aligned): no unlabeled dash. */}
      {wide ? <View style={styles.impact} testID={`${props.testID}.impact`}>
        {estimate && estimateValue ? <>
          {withEstimateDetail(<Text style={[styles.impactValue, text('title')]}>{estimateValue}</Text>)}
          <Text style={[styles.quiet, text('subtitle')]} numberOfLines={2}>{t(`usage.board.coach.method_${estimate.method}`)}</Text>
        </> : null}
      </View> : null}
      {wide ? <View style={styles.actionsSide}>{action}</View> : null}
      {controller ? (
        <ItemRowActions
          title={title}
          compactThreshold={Number.POSITIVE_INFINITY}
          overflowOpen={optionsOpen}
          onOverflowOpenChange={next => { if (next !== optionsOpen) toggleOptions(); }}
          overflowTriggerTestID={`${props.testID}.more`}
          overflowTriggerAccessibilityLabel={t(
            'usage.board.coach.findingOptions',
            { title },
          )}
          actions={[
            {
              id: 'dismiss',
              title: t('usage.board.coach.dismiss'),
              icon: 'x',
              disabled: pending,
              onPress: () => {
                void controller.dismiss(props.query, finding.evidenceKey);
              },
            },
            {
              id: 'snooze',
              title: t('usage.board.coach.snoozeWeek'),
              icon: 'bell-slash',
              disabled: pending,
              onPress: () => {
                void controller.snooze(
                  props.query,
                  finding.evidenceKey,
                  Date.now() + WEEK_MS,
                );
              },
            },
          ]}
        />
      ) : null}
    </View>
  );
});

function UsageCoachChecks(
  props: Readonly<{
    testID: string;
    insufficient: readonly Extract<
      UsageCoachConceptEvaluation,
      { status: 'insufficient_evidence' }
    >[];
    clear: readonly UsageCoachConceptEvaluation[];
    /** Sessions read and checks waiting for evidence: the method behind the list, one line at its head. */
    facts?: string;
    /** Those facts are still being read: their line keeps its room, so the list below never moves when they land. */
    reading: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const metrics = usePageRowMetrics('list');
  const size = {
    fontSize: metrics.subtitle.fontSize,
    lineHeight: metrics.subtitle.lineHeight,
  };
  return (
    <UsagePlanDisclosure title={t('usage.board.coach.showChecks')} testID={props.testID}>
        <View style={styles.checksList} testID={`${props.testID}.list`}>
          {props.facts || props.reading
            ? <Text style={[styles.quiet, size]} testID={`${props.testID}.facts`}>{props.facts || '\u00A0'}</Text> : null}
          {props.insufficient.map((row) => (
            <View key={row.detectorId} style={styles.checkRow}>
              <Icon
                name={DETECTOR_GLYPHS[row.detectorId]}
                size={ICON_SIZE.sm}
                color={theme.colors.text.tertiary}
              />
              <Text style={[styles.checkText, size]}>
                <Text style={styles.checkName}>
                  {t(`usage.board.coach.detector_${row.detectorId}`)}
                </Text>
                {` · ${t('usage.board.coach.insufficientRow', {
                  missing: row.missingEvidence
                    .map((capability) =>
                      t(`usage.board.coach.capability_${capability}`),
                    )
                    .join(', '),
                })}`}
              </Text>
            </View>
          ))}
          {props.clear.map((row) => (
            <View key={row.detectorId} style={styles.checkRow}>
              <Icon
                name={DETECTOR_GLYPHS[row.detectorId]}
                size={ICON_SIZE.sm}
                color={theme.colors.text.tertiary}
              />
              <Text style={[styles.checkText, size]}>
                <Text style={styles.checkName}>
                  {t(`usage.board.coach.detector_${row.detectorId}`)}
                </Text>
                {` · ${t('usage.board.coach.noFinding')}`}
              </Text>
            </View>
          ))}
        </View>
    </UsagePlanDisclosure>
  );
}

/** How one finding was measured: its kind and method, its figures (the children), then the records it rests on (hundreds of them lead with a few). */
function UsageCoachFindingMethod({ finding, line, textStyle, testID, children }: React.PropsWithChildren<{ finding: UsageCoachFinding; line: string;
  textStyle: TextStyle; testID: string }>) {
  const [expanded, setExpanded] = React.useState(false);
  const records = leadingUsageRows(finding.evidence, expanded);
  return (
    <>
      <Text style={[styles.evidence, textStyle]}>{`${t(`usage.board.coach.basis_${finding.basis.kind}`)} · ${line}`}</Text>
      <Text selectable style={[styles.quiet, textStyle]}>{finding.basis.method}</Text>
      <Text style={[styles.whyHeading, textStyle]}>{t('usage.board.coach.observationsTitle')}</Text>
      {children}
      {records.rows.map(reference => <Text selectable key={`${reference.kind}:${reference.id}`} testID={`${testID}.${reference.id}`} style={[styles.evidence, textStyle]}>
        {`${t(`usage.board.coach.evidence_${reference.kind}`)} · ${formatWithCachedDateTimeFormatter(reference.observedAtMs, undefined, {
          year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        })}`}<Text style={styles.quiet}>{` · ${reference.id}`}</Text>
      </Text>)}
      <UsageShowAllRows label={t('usage.board.coach.observationsTitle')} testID={`${testID}.showAll`}
        total={finding.evidence.length} hidden={records.hidden} expanded={expanded} onToggle={() => setExpanded(value => !value)} />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.space.s12, minWidth: 0 },
  band: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s24, rowGap: theme.space.s12, paddingBottom: theme.space.s4 },
  bandFact: { minWidth: 112, flexGrow: 1, flexBasis: 0 },
  // The Why panel: the meaning, sources and method on one quiet rule under the finding.
  why: {
    gap: theme.space.s4,
    paddingLeft: theme.space.s12,
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.border.default,
  },
  whyHeading: { ...Typography.default('semiBold'), color: theme.colors.text.secondary, marginTop: theme.space.s6 },
  link: { ...Typography.default(), color: theme.colors.text.link },
  digest: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s6 },
  digestText: { flex: 1, minWidth: 220, gap: 1 },
  hiddenRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingVertical: theme.space.s6 },
  hiddenText: { flex: 1, minWidth: 0, gap: 1 },
  list: { gap: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s12,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  // The glyph, trend, impact and menu stay on the finding's head when Why opens and the row grows.
  rowWide: { alignItems: 'flex-start' },
  // Lab d2coach-A: what to look at on the left, its order at the end; the filter scrolls before it squeezes a word.
  tools: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minWidth: 0 },
  toolsFilter: { flex: 1, minWidth: 0 },
  // Overview strip: equal columns divided by hairlines, no boxes (lab wgusage-CD Coach).
  strip: { flexDirection: 'row', alignItems: 'stretch' },
  card: { flex: 1, minWidth: 0, borderTopWidth: 0, paddingVertical: theme.space.s4 },
  // Columns sit on the card's own inset; a hairline divides neighbours, never the first one.
  stripRule: { width: StyleSheet.hairlineWidth, marginHorizontal: 18, backgroundColor: theme.colors.border.default },
  impact: { width: 120, alignItems: 'flex-end', gap: 1 },
  trend: { width: 180, gap: theme.space.s4, justifyContent: 'center' },
  trendBelow: { width: '100%', maxWidth: 240, marginTop: theme.space.s4 },

  impactValue: { ...Typography.default('semiBold'), color: theme.colors.state.success.textForeground, fontVariant: ['tabular-nums'] },
  glyph: { paddingTop: theme.space.s2 },
  main: { flex: 1, minWidth: 0, gap: theme.space.s2 },
  title: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  evidence: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  estimate: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
  },
  quiet: { ...Typography.default(), color: theme.colors.text.tertiary },
  actionsBelow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    marginTop: theme.space.s8,
  },
  actionsSide: { flexShrink: 0, alignItems: 'flex-end' },
  appliedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    flexWrap: 'wrap',
  },
  applied: { ...Typography.default(), color: theme.colors.text.secondary },
  checks: { gap: theme.space.s6 },
  checksList: { gap: theme.space.s6 },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8 },
  checkText: {
    ...Typography.default(),
    color: theme.colors.text.secondary,
    flex: 1,
  },
  checkName: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
}));

/** Every Coach first read holds its one-line floor (`UsageBodyReadingRoom`); findings grow the card from there. */
const COACH_READING_SHAPE = Object.freeze({ kind: 'stateLine' as const });
