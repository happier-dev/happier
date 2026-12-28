import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { fitWidgetBodyRows, Status, useWidgetPresentation } from '@happier-dev/plugin-ui';
import { HAPPIER_DATA_METRICS, HAPPIER_PAGE_TEXT, ReadingDots, resolveHappierDataGridGeometry } from '@happier-dev/plugin-ui/presentation';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { SavedHealthCheckRefV1Schema } from '@happier-dev/protocol/inputs/savedHealthCheckOptions';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { useAccountConfiguredChecks } from '@/components/store/inventory/managedOperationalInventory';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useWidgetBodyRowHeight, WidgetFrameBodyRowsContext } from '@/components/widgets/frame/widgetFrameBody';
import { WidgetDotStrip, type WidgetDotStripItem } from '@/components/widgets/frame/WidgetDotStrip';
import { useWidgetSummaryHeightPx, WidgetSummary } from '@/components/widgets/frame/WidgetSummary';
import {
  useWidgetFrameBodyCaption,
  useWidgetFrameBodyIdentity,
  useWidgetFrameBodyOpen,
  useWidgetFrameBodyMeta,
} from '@/components/widgets/frame/widgetFrameBodyCaption';
import { Typography } from '@/constants/Typography';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { SERVICES_ROUTE } from './deploymentNavigation';
import { formatServiceCheckMoment } from './formatServiceCheckMoment';
import { ServiceCheckBars, type ServiceCheckBarCell } from './ServiceCheckBars';
import { ServiceCheckList } from './ServiceCheckList';
import { serviceCheckRowForCheck, serviceCheckRowHref, type ServiceCheckRow } from './sharedServiceChecks';
import {
  SERVICE_CHECK_ROW_BARS,
  checkStaleStateLabel,
  readServiceCheckFacts,
  serviceCheckListFacts,
  serviceCheckMonitorSummary,
  serviceCheckShownDefinition,
  serviceCheckStale,
  serviceCheckStatusTone,
  serviceCheckStatusWord,
  serviceCheckUptimeText,
  type ServiceCheckListFacts,
  serviceCheckEnabled,
} from './serviceCheckPresentation';
import { useServiceCheckIdleObservers } from './useServiceCheckOfflineObservers';

const m = 'projects.deployments.monitoring' as const;
const NO_CHECKS: readonly ManagedConfiguredCheckRow[] = [];
const NO_READINGS: ServiceCheckListFacts['readings'] = [];
const GLANCE_MIN_PLOT_PX = 40;
const GLANCE_OUTCOMES_HEIGHT_PX = resolveHappierDataGridGeometry({ variant: 'heatmap', layout: 'bars', size: 'inline',
  rows: 1, columns: SERVICE_CHECK_ROW_BARS }).bar?.height ?? 0;
const GLANCE_SUMMARY_SHARE = 0.44;
const GLANCE_SUMMARY_MAX_PX = 340;
const NO_MARK_TITLE = null;

/**
 * Read saved Checks through the same definition and result owner as Monitoring, only while presented.
 */
export function ServiceCheckWidgetBody(props: Readonly<{ input: Readonly<Record<string, JsonValue>>; serverId: string; testID: string }>) {
  const parsed = SavedHealthCheckRefV1Schema.safeParse(props.input.check);
  const selected = Object.hasOwn(props.input, 'check');
  const address = parsed.success && areServerProfileIdentifiersEquivalent(parsed.data.serverId, props.serverId) ? parsed.data : null;
  const presented = useLayoutPresentationActive();
  const lifetime = useActiveServerAccountScopeLifetime();
  const scope = lifetime && areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, props.serverId) ? lifetime.scope : null;
  const checks = useAccountConfiguredChecks(scope, presented && (!selected || address !== null), address ?? undefined, !selected);
  const source = selected ? checks.rows[0] : undefined;
  const checkId = address?.checkId;
  const row = React.useMemo(() => source?.definitionFacts.kind === 'available' && checkId !== undefined
    ? serviceCheckRowForCheck(source, checkId) : source, [source, checkId]);
  const head = row ? serviceCheckShownDefinition(row.definitionFacts, null) : null;
  const environment = presented && head?.kind === 'available' ? head.definition.keyFlowEnvironmentName ?? null : null;
  if (!selected) return <AllChecksWidget checks={checks} scope={scope} testID={props.testID} />;
  if (!address) return <ServiceCheckWidgetState text={t(`${m}.widgetChooseCheck`)} testID={`${props.testID}.choose`} />;
  if (row) return <ServiceCheckWidgetView row={row} environmentName={environment} testID={props.testID} />;
  return checks.coverage === 'loading' ? <ServiceCheckWidgetLoading testID={`${props.testID}.loading`} />
    : checks.coverage === 'available' ? <ServiceCheckWidgetState text={t(`${m}.widgetCheckMissing`)} testID={`${props.testID}.missing`} />
    : <ServiceCheckWidgetCoverage count={0} continuation={checks.continuation} testID={`${props.testID}.coverage`} />;
}

function AllChecksWidget({ checks, scope, testID }: Readonly<{
  checks: ReturnType<typeof useAccountConfiguredChecks>;
  scope: Parameters<typeof useAccountConfiguredChecks>[0];
  testID: string;
}>) {
  const offline = useServiceCheckIdleObservers(checks.rows, scope);
  return <AllChecksWidgetView rows={checks.rows} coverage={checks.coverage} continuation={checks.continuation}
    scope={scope} offline={offline} testID={testID} />;
}

/**
 * Every saved Check (lab Checks): how many pass as the card's figure, the one that needs the person as its sentence,
 * then the Checks that fit, those needing the person first. Small has no room for a row: its Checks are a strip of named
 * dots, as Machines Small is.
 */
export function AllChecksWidgetView({ rows, coverage, continuation, scope, offline, testID }: Readonly<{
  rows: readonly ManagedConfiguredCheckRow[];
  coverage: ReturnType<typeof useAccountConfiguredChecks>['coverage'];
  continuation: ReturnType<typeof useAccountConfiguredChecks>['continuation'];
  scope: Parameters<typeof useAccountConfiguredChecks>[0];
  offline: ReadonlySet<string>;
  testID: string;
}>) {
  const router = useRouter();
  const { theme } = useUnistyles();
  const presentation = useWidgetPresentation();
  const small = presentation?.size === 'small';
  const title = t(`${m}.checks`);
  const identity = React.useMemo(() => ({ title }), [title]);
  useWidgetFrameBodyIdentity(identity);
  const rowsFit = React.useContext(WidgetFrameBodyRowsContext) ?? 1;
  const rowHeight = useWidgetBodyRowHeight();
  const summary = React.useMemo(() => serviceCheckMonitorSummary(rows, offline), [rows, offline]);
  const complete = coverage === 'available';
  const pending = coverage === 'loading';
  const ordered = React.useMemo(() => {
    const down: ManagedConfiguredCheckRow[] = [];
    const degraded: ManagedConfiguredCheckRow[] = [];
    const rest: ManagedConfiguredCheckRow[] = [];
    for (const row of rows) {
      if (!summary.needsYou.has(row.key)) rest.push(row);
      else if (readServiceCheckFacts(row.lastResults).status === 'down') down.push(row);
      else degraded.push(row);
    }
    return [...down, ...degraded, ...rest];
  }, [rows, summary.needsYou]);
  const lead = ordered[0] && summary.needsYou.has(ordered[0].key) ? serviceCheckListFacts(ordered[0]) : null;
  const counted = summary.passing + summary.degraded + summary.down + summary.notChecked;
  const sentence = lead ? t(`${m}.widgetLeadingProblem`, { name: lead.title, state: lead.causeText ?? lead.lastResult ?? serviceCheckStatusWord(lead.status) })
    : summary.notChecked > 0 ? t(`${m}.glanceNotChecked`, { count: summary.notChecked }) : undefined;
  const summaryHeight = useWidgetSummaryHeightPx(counted > 0 ? { unit: true, sentence: sentence !== undefined } : null);
  // The rows that fit under the summary; what is left is said in the frame's one footer ("3 more · Open Deployments"),
  // so only a partial read charges the body a line of its own.
  const fit = fitWidgetBodyRows({ count: ordered.length, allowance: rowsFit * rowHeight, rowHeight,
    leadingHeight: summaryHeight + (complete ? 0 : rowHeight), overflowHeight: 0 });
  const hidden = rows.length - fit.count;
  const shown = React.useMemo(() => ordered.slice(0, fit.count), [ordered, fit.count]);
  const selection = React.useMemo(() => ({ selectedKey: null, onSelectedRow: () => undefined,
    onSelect: (row: ServiceCheckRow) => router.push(serviceCheckRowHref(row) as never) }), [router]);
  const openDeployments = React.useCallback(() => router.push(SERVICES_ROUTE as never), [router]);
  const destination = t('projects.pages.deployments');
  const attention = complete && !small && hidden > 0 ? t('tools.common.more', { count: hidden }) : undefined;
  const open = React.useMemo(() => ({ destination, onPress: openDeployments, ...(attention ? { attention } : {}) }),
    [attention, destination, openDeployments]);
  useWidgetFrameBodyOpen(rows.length > 0 ? open : null);
  const strip = React.useMemo(() => !small ? null : ordered.map((row): WidgetDotStripItem => {
    const { colors } = theme;
    const name = serviceCheckListFacts(row).title;
    const status = serviceCheckStale(row, offline) ? 'notChecked' as const : readServiceCheckFacts(row.lastResults).status;
    const tone = serviceCheckEnabled(row) ? serviceCheckStatusTone(status) : null;
    const word = !serviceCheckEnabled(row) ? t('projects.deployments.services.paused') : status === 'up' ? null : serviceCheckStatusWord(status);
    return {
      key: row.key,
      name,
      color: tone ? colors.state[tone].foreground : serviceCheckEnabled(row) && status === 'up' ? colors.state.success.foreground : colors.text.tertiary,
      accessibilityLabel: word ? `${name}, ${word}` : name,
      testID: `${testID}.strip.${row.key}`,
      onPress: () => selection.onSelect(row),
    };
  }), [offline, ordered, selection, small, testID, theme]);
  if (pending && rows.length === 0) return <ServiceCheckWidgetLoading testID={`${testID}.loading`} />;
  if (complete && rows.length === 0) return <SurfaceStateCard kind="empty" replacesContent testID={`${testID}.empty`}
    title={t(`${m}.widgetNoChecks`)} reason={t(`${m}.widgetNoChecksHow`)}
    action={{ label: t(`${m}.openServices`), onPress: openDeployments }} />;
  return <>
    {counted > 0 ? <WidgetSummary testID={`${testID}.summary`} figure={t(`${m}.widgetSummaryOf`, { count: summary.passing, total: counted })}
      unit={t(`${m}.widgetChecksPassing`, { total: counted })} {...(sentence ? { sentence } : {})}
      {...(lead?.lastTone ? { tone: lead.lastTone } : {})} /> : null}
    {strip ? strip.length === 0 ? null : <WidgetDotStrip testID={testID} items={strip} total={strip.length} width={presentation?.geometry?.width}
      onOpenAll={openDeployments} />
    : shown.length > 0 ? <ServiceCheckList rows={shown} {...(lead?.causeText ? { causeStatedFor: ordered[0]!.key } : {})} scope={scope} offlineObservers={offline} selection={selection}
      testID={testID} accessibilityLabel={title} /> : null}
    {complete ? null : <ServiceCheckWidgetCoverage count={rows.length} continuation={continuation} testID={`${testID}.coverage`} />}
  </>;
}

function ServiceCheckWidgetCoverage({ count, continuation, testID }: Readonly<{
  count: number;
  continuation: (() => void) | undefined;
  testID: string;
}>) {
  return <SurfaceStateCard kind="unavailable" size="line" testID={testID}
    title={count > 0 ? t(`${m}.checksAtLeast`, { count }) : t(`${m}.widgetChecksUnread`)}
    {...(continuation ? { action: { label: t('common.retry'), onPress: continuation } } : {})} />;
}

function ServiceCheckWidgetState(props: Readonly<{ text: string; testID: string }>) {
  return <SurfaceStateCard testID={props.testID} kind="unavailable" replacesContent title={props.text} />;
}

/**
 * One Check as a glance (lab "Checkout · key flow · Production"): its latest figure, a Key flow's rule or a check's
 * 30-day uptime under it, and its last checks as bars. The figure and the state speak in colour only while the Check
 * is failing; healthy says nothing at the frame's end.
 */
export function ServiceCheckWidgetView(props: Readonly<{ row: ManagedConfiguredCheckRow; environmentName: string | null; testID: string }>) {
  const { theme } = useUnistyles();
  const facts = React.useMemo(() => serviceCheckListFacts(props.row, SERVICE_CHECK_ROW_BARS, 'saved'), [props.row]);
  const loading = props.row.definitionFacts.kind === 'loading';
  const identity = React.useMemo(() => loading ? NO_MARK_TITLE : { title: facts.title, mark: 'pulse' as const }, [facts.title, loading]);
  useWidgetFrameBodyIdentity(identity);
  useWidgetFrameBodyCaption([facts.kind, props.environmentName].filter(Boolean).join(' · ') || null);
  const presented = useLayoutPresentationActive();
  const watched = React.useMemo(() => presented ? [props.row] : NO_CHECKS, [presented, props.row]);
  const offline = useServiceCheckIdleObservers(watched, props.row.scope);
  const stale = serviceCheckStale(props.row, offline);
  const enabled = serviceCheckEnabled(props.row);
  const tone = enabled && !stale ? serviceCheckStatusTone(facts.status) : null;
  const stateWord = !enabled ? t('projects.deployments.services.paused')
    : stale ? checkStaleStateLabel(facts)
      : tone !== null || facts.status === 'unknown' || facts.status === 'notChecked' ? serviceCheckStatusWord(facts.status) : null;
  const meta = React.useMemo(() => stateWord === null ? null : tone
    ? <CorePluginUiPresentationScope><Status tone={tone} label={stateWord} presentation="inline" /></CorePluginUiPresentationScope>
    : <Text style={{ ...Typography.variant('meta'), color: theme.colors.text.secondary }} numberOfLines={1}>{stateWord}</Text>,
  [stateWord, theme.colors.text.secondary, tone]);
  useWidgetFrameBodyMeta(meta);
  const uptime = serviceCheckUptimeText(facts.uptimePercent);
  const caption = facts.ruleText ?? (tone !== null && facts.causeText ? facts.causeText : uptime ? t(`${m}.uptimeOverDays`, { percent: uptime }) : null);
  const cells = React.useMemo((): readonly ServiceCheckBarCell[] => facts.recent.bars.map((bar) => ({
    key: bar.key, tone: bar.tone,
    label: bar.observedAt === null ? t('projects.deployments.healthNotChecked') : formatServiceCheckMoment(bar.observedAt),
    valueLabel: [bar.status ? serviceCheckStatusWord(bar.status) : null, bar.valueLabel].filter(Boolean).join(' · ') || undefined,
  })),
    [facts.recent.bars]);
  return (
    <ServiceCheckGlance testID={props.testID} cells={facts.status === 'loading' ? 'loading' : cells} partialLead={facts.recent.partialLead}
      readings={facts.status === 'loading' ? 'loading' : facts.readings} limit={facts.limit}
      until={facts.recent.bars.at(-1)?.observedAt ?? null} stale={stale} historical={!enabled || stale}
      metric={{ value: facts.valueText ?? '—', ...(facts.valueLabel ? { unit: facts.valueLabel } : {}),
        ...(caption ? { caption } : {}), ...(tone && caption ? { tone } : {}) }} />
  );
}

/** A Check still being read: the glance's own shape, so the Check lands in place. */
export function ServiceCheckWidgetLoading(props: Readonly<{ testID: string }>) {
  return <ServiceCheckGlance testID={props.testID} metric={null} cells="loading" readings="loading" limit={null} until={null} partialLead={false} />;
}

/**
 * The glance's one shape: the card summary (Home widgets r5: the value, what it measures, the limit or cause line),
 * then the last checks as bars. A Check still being read (`metric: null`) holds that same shape (the summary's pending
 * lines, the bars' empty slots), so the Check lands in place instead of replacing a list of placeholder rows.
 */
function ServiceCheckGlance(props: Readonly<{
  testID: string;
  metric: Readonly<{ value: string; unit?: string; caption?: string; tone?: 'warning' | 'danger' }> | null;
  cells: React.ComponentProps<typeof ServiceCheckBars>['cells'];
  /** The measured runs in the same window as the outcome cells. */
  readings: ServiceCheckListFacts['readings'] | 'loading';
  limit: ServiceCheckListFacts['limit'];
  /** The latest run: the dots' axis ends there, so runs without a value leave the end empty instead of shifting it. */
  until: number | null;
  partialLead: boolean;
  stale?: boolean;
  historical?: boolean;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const widget = useWidgetPresentation();
  // A compact card sets the summary beside the dots; a taller one stands them under it.
  const side = widget?.footprint.height === 'compact';
  const axisHeight = HAPPIER_DATA_METRICS.axisGapPx + Number(HAPPIER_PAGE_TEXT.meta.lineHeight);
  const summaryHeight = useWidgetSummaryHeightPx(side ? null : {
    unit: Boolean(props.metric?.unit),
    sentence: true,
    pending: props.metric === null,
    hairline: false,
  });
  const outcomesRoom = GLANCE_OUTCOMES_HEIGHT_PX + HAPPIER_DATA_METRICS.blockGapPx;
  const plotHeight = widget?.bodyAllowance === undefined ? undefined
    : Math.max(GLANCE_MIN_PLOT_PX, widget.bodyAllowance - axisHeight - outcomesRoom
      - (side ? 0 : summaryHeight + HAPPIER_DATA_METRICS.blockGapPx));
  const readings = props.readings === 'loading' ? NO_READINGS : props.readings;
  const dotted = props.readings === 'loading' || props.readings.length > 0;
  const bodyWidthPx = widget?.geometry?.width;
  const summaryWidthPx = side && dotted && bodyWidthPx !== undefined
    ? Math.min(bodyWidthPx * GLANCE_SUMMARY_SHARE, GLANCE_SUMMARY_MAX_PX) : bodyWidthPx;
  const summary = props.metric ? (
    <WidgetSummary testID={`${props.testID}.value`} hairline={false} figure={props.metric.value} widthPx={summaryWidthPx}
      {...(props.metric.unit ? { unit: props.metric.unit } : {})}
      {...(props.metric.caption ? { sentence: props.metric.caption } : {})}
      {...(props.metric.tone ? { tone: props.metric.tone } : {})} />
  ) : (
    // The sentence line (the uptime or the Key flow's rule) is held too: a Check almost always has one.
    <WidgetSummary testID={`${props.testID}.value`} hairline={false} figure={t('common.loading')} pending />
  );
  const outcomes = <ServiceCheckBars testID={`${props.testID}.bars`} cells={props.cells} slots={SERVICE_CHECK_ROW_BARS}
    size="inline" label={t(`${m}.columnRecent`, { count: SERVICE_CHECK_ROW_BARS })} partialLead={props.partialLead} stale={props.stale} decorative={false} />;
  const dots = dotted ? (
      <CorePluginUiPresentationScope>
        <ReadingDots theme={pluginTheme} testID={`${props.testID}.readings`}
          label={t(`${m}.columnRecent`, { count: readings.length })} readings={readings} limit={props.limit}
          {...(plotHeight === undefined ? {} : { plotHeight })}
          {...(props.until === null ? {} : { until: props.until })}
          startLabel={readings[0] ? formatShortRelativeTime(readings[0].at) : ''}
          endLabel={readings.length === 0 ? '' : props.historical
            ? (props.until === null ? '' : formatShortRelativeTime(props.until))
            : t('homeWidgets.latestRunsNow')} />
      </CorePluginUiPresentationScope>
  ) : null;
  return (
    <View testID={props.testID} style={{ flexGrow: 1, justifyContent: 'space-between', gap: HAPPIER_DATA_METRICS.blockGapPx }}>
      {side && dots ? <View style={{ flexDirection: 'row', gap: HAPPIER_DATA_METRICS.blockGapPx * 2 }}>
        <View style={{ width: `${GLANCE_SUMMARY_SHARE * 100}%`, maxWidth: GLANCE_SUMMARY_MAX_PX }}>{summary}</View>
        <View style={{ flex: 1, minWidth: 0 }}>{dots}</View>
      </View> : <>{summary}{dots}</>}
      {outcomes}
    </View>
  );
}
