import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  CollectionConditionTokens,
  CollectionFilterMenu,
  useCollectionConditionEditorLabels,
  type CollectionConditionEdit,
  type CollectionFilter,
  type HappierCollectionConditionValuePicker,
} from '@happier-dev/plugin-ui/components';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionList, SelectionListFilterChip } from '@/components/ui/selectionList';
import { HorizontalScrollableRow } from '@/components/ui/scroll/HorizontalScrollableRow';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { getAppFormattingLocale, formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

import { TelemetryCard } from '../TelemetryCard';
import { TelemetryMenu } from '../TelemetryMenu';
import { telemetryCaptureFailure, telemetryCompareRecoveryReason } from '../telemetryCaptureReads';
import {
  PRODUCT_BREAKDOWN_CARDS,
  ProductBreakdownCard,
  type LoadedProductBreakdown,
  type ProductBreakdownSegment,
  type ReadProductBreakdown,
} from './ProductBreakdownCard';
import type { ProductViewBreakdown, ProductViewChoice, ReadProductChoicePage, ReadProductPropertyChoices } from './productAnalyticsReads';
import { formatProductWindow } from './productAnalyticsFormat';
import {
  readProductPropertySelection,
  removeProductFilter,
  setProductFilter,
  type ProductAnalyticsData,
  type ProductBreakdownList,
  type ProductDeployImpact,
  type ProductDeployMarker,
  type ProductFilter,
  type ProductFilterDimension,
  type ProductFunnelEdit,
  type ProductImpactDimension,
  type ProductMetricId,
  type ProductRetentionState,
} from './productAnalyticsModel';
import { ProductFunnelCard, type ProductFunnelStatus } from './ProductFunnelCard';
import { ProductKpiStrip } from './ProductKpiStrip';
import { ProductLiveNowButton } from './ProductLiveNow';
import { ProductOnboarding } from './ProductOnboarding';
import { ProductChoicePageAction, ProductPropertyPicker, useProductChoicePages } from './ProductPropertyPicker';
import { ProductRetentionCard } from './ProductRetentionCard';
import type { ProductEventsEndpoint } from './ProductEventsSnippet';
import {
  applyProductConditionEdit,
  buildProductConditionModel,
  type ProductTestFields,
  PRODUCT_STATED_FILTER_DIMENSIONS,
} from './productFilters';
import { ProductTrendChart, type ProductChartForm } from './ProductTrendChart';
import { useProductAnalyticsRead } from './useProductAnalyticsRead';

/** Below this page width the tab recomposes for a phone (BRIEF §10). */
export const PRODUCT_PHONE_BELOW_PX = 600;
/** At this width the four breakdown cards stand two by two: the Telemetry tab's content column (~820 px) holds two. */
const TWO_UP_FROM_PX = 760;
const ALL_RELEASES = '';
const NO_LOADED_BREAKDOWNS: Partial<Record<ProductImpactDimension, LoadedProductBreakdown>> = Object.freeze({});
const NO_FUNNELS: NonNullable<ProductAnalyticsData['funnels']> = Object.freeze([]);

const CLOSED_IMPACT = Object.freeze({ kind: 'closed' } as const);
type ImpactState = typeof CLOSED_IMPACT | (Readonly<{ marker: ProductDeployMarker; scope?: object }> & (
  | Readonly<{ kind: 'reading' }>
  | Readonly<{ kind: 'open'; impact: ProductDeployImpact }>
  | Readonly<{ kind: 'failed'; code: string }>
));

/** The time range the host owns, drawn in the page's one line of controls. */
export type ProductAnalyticsRange = Readonly<{
  testID: string;
  selectedId: string;
  options: readonly Readonly<{ id: string; label: string }>[];
  onSelect: (id: string) => void;
}>;
/** The host's own moves for the page's one "…". */
export type ProductAnalyticsMenu = Readonly<Pick<React.ComponentProps<typeof TelemetryMenu>,
  'onOpenSettings' | 'onAddTelemetry' | 'openingSetup'> & {
  onClear?: (() => Promise<void>) | null;
}>;

export type ProductAnalyticsViewProps = Readonly<{
  range?: ProductAnalyticsRange;
  menu?: ProductAnalyticsMenu;
  /** Null while the first read is in flight. */
  data: ProductAnalyticsData | null;
  refreshing?: boolean;
  /** The owner's typed failure, passed through unchanged (plan P02). */
  failure: Readonly<{ code: string; message?: string; detail?: string }> | null;
  onRetry?: () => void;
  environmentName: string;
  collectorName: string;
  window: Readonly<{ label: string; ms: number }>;
  /** The time the page reads ages against; the host advances it on its pushes, never on a timer here. */
  now: number;
  filters: readonly ProductFilter[];
  /** The A/B tests of this Environment and the versions of the chosen one. */
  testFields?: ProductTestFields;
  onFiltersChange: (filters: readonly ProductFilter[]) => void;
  onCreateView?: (choice: ProductViewChoice) => Promise<'saved' | 'approval' | undefined>;
  readBreakdown?: ReadProductBreakdown;
  /** `telemetry.events.names.list`, read on demand only when the Funnel editor opens. */
  readEventNames?: (signal: AbortSignal) => Promise<readonly string[]>;
  readReleaseChoices?: ReadProductChoicePage;
  readPropertyChoices?: ReadProductPropertyChoices;
  selection?: object;
  onLiveOpenChange?: (open: boolean) => void;
  liveFailure?: string | null;
  onLiveRetry?: () => void;
  receiptFailure?: string | null;
  /** `telemetry.regressions.compare` for the live release; absent where the reader cannot compare. */
  readImpact:
    | ((marker: ProductDeployMarker, signal: AbortSignal) => Promise<ProductDeployImpact>)
    | null;
  /** Identity of the inputs used by the comparison reader. */
  impactScope?: object;
  impactRefreshKey?: number | null;
  /** The checkout for an exact release pair, mounted under the chart on demand. */
  renderCommitDiff?: (
    impact: Extract<ProductDeployImpact, { kind: 'compared' }>,
  ) => React.ReactNode;
  /** An older release's identity and diff (BRIEF §8: only the live release compares). */
  onOpenRelease?: (marker: ProductDeployMarker) => void;
  /** `telemetry.funnel.set` for one named funnel; null where the reader cannot edit funnels. */
  onSaveFunnel: ((edit: ProductFunnelEdit) => Promise<void>) | null;
  onDeleteFunnel?: ((funnelId: string) => Promise<void>) | null;
  onReloadFunnel?: () => void;
  funnelStatus?: ProductFunnelStatus;
  onRetryFunnel?: () => void;
  /** Measures another of the Environment's named funnels. */
  onSelectFunnel?: (funnelId: string) => void;
  /** `telemetry.events.export` for the active window; null where export is unavailable. */
  onExportEvents?: ((format: 'ndjson' | 'json') => Promise<
    Readonly<{ status: 'shared'; count: number; hasMore: boolean }>
    | Readonly<{ status: 'unavailable' | 'canceled' }>
  >) | null;
  /** `telemetry.events.delete-actor` for one actorId; null where destructive actions are disallowed. */
  onDeleteActor?: ((actorId: string) => Promise<Readonly<{ deleted: number }>>) | null;
  /** `telemetry.events.retention`, read beside the page so it never holds the rest of the page. */
  retention: ProductRetentionState;
  onRetentionRetry?: () => void;
  endpoint: ProductEventsEndpoint;
  testID?: string;
}>;

/**
 * The canonical Product analytics page (plan U3, lab `native-analytics-1202`): one owner for the Environment's
 * Telemetry → Product tab and the Insights column. It renders its owners' typed results (trend, breakdowns, funnel,
 * receipts, compare) and keeps only presentation state: the chosen KPI, the chart form, the previous-period overlay,
 * and which deploy is being compared.
 */
export function ProductAnalyticsView(props: ProductAnalyticsViewProps) {
  const testID = props.testID ?? 'project-deployments.telemetry.product';
  const { theme } = useUnistyles();
  const locale = getAppFormattingLocale();
  const [width, setWidth] = React.useState<number | null>(null);
  const phone = width !== null && width < PRODUCT_PHONE_BELOW_PX;
  const twoUp = width !== null && width >= TWO_UP_FROM_PX;
  const [metric, setMetric] = React.useState<ProductMetricId>('visitors');
  const [breakdownSegments, setBreakdownSegments] = React.useState<Partial<Record<ProductImpactDimension, ProductBreakdownSegment>>>({});
  const { selection, readBreakdown } = props;
  const [loadedBreakdowns, setLoadedBreakdowns] = React.useState<{
    selection?: object;
    cards: Partial<Record<ProductImpactDimension, LoadedProductBreakdown>>;
  } | null>(null);
  const loadedCards = loadedBreakdowns && loadedBreakdowns.selection === selection
    ? loadedBreakdowns.cards : NO_LOADED_BREAKDOWNS;
  const onBreakdownLoaded = React.useCallback((id: ProductImpactDimension, result: LoadedProductBreakdown) => {
    setLoadedBreakdowns(current => ({
      selection,
      cards: { ...(current?.selection === selection ? current?.cards : undefined), [id]: result },
    }));
  }, [selection]);
  const [form, setForm] = React.useState<ProductChartForm>('line');
  const [vsPrevious, setVsPrevious] = React.useState(true);
  const [compared, setImpactState] = React.useState<ImpactState>(CLOSED_IMPACT);
  const { impactScope } = props;
  const impactState = compared.kind !== 'closed' && compared.scope === impactScope ? compared : CLOSED_IMPACT;
  const [diffOpen, setDiffOpen] = React.useState(false);
  const [actionBusy, setActionBusy] = React.useState(false);
  const actionBusyRef = React.useRef(false);
  const { readImpact, onFiltersChange, filters, onOpenRelease, onExportEvents, onDeleteActor, onCreateView } = props;
  const viewMetric = impactState.kind === 'closed'
    && props.data?.kpis.some((kpi) => kpi.id === metric)
    && (metric !== 'visitors' || props.data.actorsAvailable)
    && (metric !== 'conversionRate' || (props.data.funnel && props.data.activeFunnelId))
    ? metric : null;

  const hasMoreActions = Boolean(onExportEvents || onDeleteActor || (onCreateView && viewMetric));
  const createView = React.useCallback(async (choice: ProductViewChoice) => {
    if (!onCreateView || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    try {
      const result = await onCreateView(choice);
      if (result === 'saved') Modal.alert(t('deploymentTelemetry.product.actions.viewCreated'));
      if (result === 'approval') Modal.alert(t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description'));
    } catch (error) {
      const { code } = telemetryCaptureFailure(error);
      if (!isActionApprovalDeclinedErrorCode(code)) {
        Modal.alert(t('deploymentTelemetry.product.actions.viewCreateFailed'), resolveActionExecutionErrorMessage(error, t('errors.tryAgain')));
      }
    } finally {
      actionBusyRef.current = false;
      setActionBusy(false);
    }
  }, [onCreateView]);
  const createBreakdownView = React.useCallback(
    (segment: ProductViewBreakdown) => createView({ kind: 'breakdown', segment }),
    [createView],
  );
  const onSelectMoreAction = React.useCallback(
    async (id: string) => {
      if (actionBusyRef.current) return;
      if (id === 'create-view' && viewMetric) {
        await createView({ kind: 'metric', metric: viewMetric });
        return;
      }
      if (id === 'export' && onExportEvents) {
        actionBusyRef.current = true;
        setActionBusy(true);
        try {
          const result = await onExportEvents('ndjson');
          if (result.status !== 'shared') {
            if (result.status === 'unavailable') {
              Modal.alert(t('deploymentTelemetry.product.actions.exportFailed'));
            }
            return;
          }
          Modal.alert(
            t('deploymentTelemetry.product.actions.exportTitle'),
            result.hasMore
              ? t('deploymentTelemetry.product.actions.exportCompletePartial', { count: result.count })
              : t('deploymentTelemetry.product.actions.exportComplete', { count: result.count }),
          );
        } catch (error) {
          const { code } = telemetryCaptureFailure(error);
          if (!isActionApprovalDeclinedErrorCode(code)) {
            Modal.alert(t('deploymentTelemetry.product.actions.exportFailed'), resolveActionExecutionErrorMessage(error, t('errors.tryAgain')));
          }
        } finally {
          actionBusyRef.current = false;
          setActionBusy(false);
        }
        return;
      }
      if (id === 'delete-actor' && onDeleteActor) {
        const entered = await Modal.prompt(
          t('deploymentTelemetry.product.actions.deleteActorTitle'),
          t('deploymentTelemetry.product.actions.deleteActorPrompt'),
          {
            placeholder: t('deploymentTelemetry.product.actions.deleteActorPlaceholder'),
            confirmText: t('deploymentTelemetry.product.actions.deleteActorConfirm'),
            cancelText: t('common.cancel'),
          },
        );
        const actorId = entered?.trim() ?? '';
        if (!actorId) return;
        actionBusyRef.current = true;
        setActionBusy(true);
        try {
          const result = await onDeleteActor(actorId);
          Modal.alert(
            t('deploymentTelemetry.product.actions.deleteActorTitle'),
            t('deploymentTelemetry.product.actions.deleteActorComplete', { count: result.deleted, actorId }),
          );
        } catch (error) {
          const { code } = telemetryCaptureFailure(error);
          if (!isActionApprovalDeclinedErrorCode(code)) {
            Modal.alert(t('deploymentTelemetry.product.actions.deleteActorFailed'), resolveActionExecutionErrorMessage(error, t('errors.tryAgain')));
          }
        } finally {
          actionBusyRef.current = false;
          setActionBusy(false);
        }
      }
    },
    [onExportEvents, onDeleteActor, createView, viewMetric],
  );
  // Its place is kept while nothing loads, so a refresh moves nothing.
  const refreshSign = (
    <View style={styles.refreshSign}>
      {props.refreshing ? <ActivitySpinner size={14} testID={`${testID}.refreshing`} /> : null}
    </View>
  );
  const moreMenu = hasMoreActions || props.menu ? (
    <TelemetryMenu
      testID={`${testID}.more`}
      onOpenSettings={props.menu?.onOpenSettings}
      onAddTelemetry={props.menu?.onAddTelemetry}
      openingSetup={props.menu?.openingSetup}
      onClear={props.menu?.onClear ?? null}
      disabled={actionBusy}
      moves={[
        ...(onCreateView && viewMetric ? [{
          id: 'createView',
          title: t('deploymentTelemetry.product.actions.createView'),
          onPress: () => { void onSelectMoreAction('create-view'); },
        }] : []),
        ...(onExportEvents ? [{
          id: 'export',
          title: t('deploymentTelemetry.product.actions.exportEvents'),
          icon: <Icon name="download" size={16} color={theme.colors.text.secondary} />,
          onPress: () => { void onSelectMoreAction('export'); },
        }] : []),
        ...(onDeleteActor ? [{
          id: 'deleteActor',
          title: t('deploymentTelemetry.product.actions.deleteActor'),
          destructive: true,
          icon: <Icon name="trash" size={16} color={theme.colors.state.danger.foreground} />,
          onPress: () => { void onSelectMoreAction('delete-actor'); },
        }] : []),
      ]}
    />
  ) : null;
  // The range stands open while the line has room. On a phone, and beside filters, it is one chip.
  const rangeOf = (folded: boolean) => !props.range ? null : folded ? (
    <SelectionListFilterChip
      filter={{
        id: props.range.testID,
        testID: props.range.testID,
        label: t('deploymentTelemetry.window.label'),
        selectedId: props.range.selectedId,
        options: props.range.options,
        onChange: props.range.onSelect,
      }}
    />
  ) : (
    <SegmentedTabBar
      role="radiogroup"
      accessibilityLabel={t('deploymentTelemetry.window.label')}
      testIDPrefix={props.range.testID}
      segmentSizing="content"
      activeTabId={props.range.selectedId}
      tabs={props.range.options}
      onSelectTab={props.range.onSelect}
    />
  );

  const impactMarker = impactState.kind === 'closed' ? null : impactState.marker;
  useProductAnalyticsRead(
    impactMarker && readImpact ? props.impactRefreshKey ?? null : undefined,
    undefined,
    React.useCallback(async (_lastEventAt, signal) => {
      if (!impactMarker || !readImpact) return;
      const settle = (result: ImpactState, keepOpen = false) => {
        if (signal.aborted) return;
        setImpactState(current => current.kind !== 'closed' && current.marker === impactMarker && current.scope === impactScope
          && !(keepOpen && current.kind === 'open') ? result : current);
      };
      try {
        const impact = await readImpact(impactMarker, signal);
        settle({ kind: 'open', marker: impactMarker, impact, scope: impactScope });
      } catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
          ? error.code : 'unknown_error';
        // A failed refresh keeps the comparison on screen. The next update reads again.
        settle({ kind: 'failed', marker: impactMarker, code, scope: impactScope }, true);
      }
    }, [impactMarker, impactScope, readImpact]),
  );
  const closeImpact = React.useCallback(() => {
    setImpactState(CLOSED_IMPACT);
    setDiffOpen(false);
  }, []);
  const onPressRelease = React.useCallback(
    (marker: ProductDeployMarker) => {
      if (!marker.live || !readImpact) {
        onOpenRelease?.(marker);
        return;
      }
      if (impactMarker?.id === marker.id) {
        closeImpact();
        return;
      }
      setDiffOpen(false);
      setImpactState({ kind: 'reading', marker, scope: impactScope });
    },
    [readImpact, onOpenRelease, impactMarker, impactScope, closeImpact],
  );
  useEscapeLayer({
    priority: ESCAPE_LAYER_PRIORITIES.overlay,
    enabled: impactState.kind !== 'closed',
    onEscape: () => {
      closeImpact();
      return true;
    },
  });

  const onFilter = React.useCallback(
    (filter: ProductFilter) => {
      const current = filters.find(
        (entry) => entry.dimension === filter.dimension,
      );
      // Pressing the chosen row again takes its filter off; pressing a sibling replaces it (BRIEF §4).
      onFiltersChange(
        current &&
          current.value === filter.value &&
          current.operator === filter.operator
          ? removeProductFilter(filters, filter.dimension)
          : setProductFilter(filters, filter),
      );
    },
    [filters, onFiltersChange],
  );

  const labels = useCollectionConditionEditorLabels();
  // The filter model reads only the page's filter facts, so a Live now tick or a funnel switch never rebuilds it.
  const breakdowns = props.data?.breakdowns;
  const { readPropertyChoices, readReleaseChoices, testFields } = props;
  const [releaseMenuOpen, setReleaseMenuOpen] = React.useState(false);
  const releasePages = useProductChoicePages(releaseMenuOpen ? readReleaseChoices : undefined, selection);
  const releaseChoices = releasePages.choices;
  const releases = React.useMemo(
    () => releaseChoices ? releaseChoices.map(choice => choice.id) : props.data?.releases,
    [releaseChoices, props.data?.releases],
  );
  const surfaces = props.data?.surfaces;
  const shownCards = React.useMemo(() => PRODUCT_BREAKDOWN_CARDS.map(card => {
    const segment = breakdownSegments[card.id] ?? card.segments[0]!;
    const loaded = readBreakdown ? loadedCards[card.id] : undefined;
    return { card, segment, loaded: loaded?.segment === segment ? loaded : undefined };
  }), [breakdownSegments, loadedCards, readBreakdown]);
  const model = React.useMemo(() => {
    const shown: Partial<Record<ProductFilterDimension, ProductBreakdownList>> = {};
    if (breakdowns) {
      for (const { card, segment, loaded } of shownCards) {
        const dimension = card.dimension(segment);
        if (dimension && loaded) shown[dimension] = loaded.list;
      }
    }
    return buildProductConditionModel(breakdowns && releases ? { breakdowns, releases, surfaces } : null, filters, shown, testFields);
  }, [breakdowns, releases, surfaces, filters, shownCards, testFields]);
  const onConditionChange = React.useCallback(
    (edit: CollectionConditionEdit) => {
      onFiltersChange(applyProductConditionEdit(filters, edit));
    },
    [filters, onFiltersChange],
  );
  const renderValuePicker = React.useCallback<HappierCollectionConditionValuePicker>(
    ({ field, values, onChange, close, maxHeight }) => field.id === 'property' && readPropertyChoices ? (
      <ProductPropertyPicker
        read={readPropertyChoices}
        selection={selection}
        active={readProductPropertySelection(values[0])}
        label={t('deploymentTelemetry.product.cards.columns.property')}
        labels={labels}
        onSelect={(value) => { onChange([value]); close(); }}
        close={close}
        maxHeight={maxHeight}
        testID={`${testID}.property-picker`}
      />
    ) : null,
    [labels, readPropertyChoices, selection, testID],
  );
  const filter = React.useMemo<CollectionFilter>(
    () => ({
      model,
      labels,
      onChange: onConditionChange,
      statedFieldIds: PRODUCT_STATED_FILTER_DIMENSIONS,
      renderValuePicker,
      testID: `${testID}.filter`,
    }),
    [model, labels, onConditionChange, renderValuePicker, testID],
  );

  const data = props.data;
  const unavailable = props.failure ? (
    <SurfaceStateCard
      testID={`${testID}.unavailable`}
      kind="unavailable"
      size={data ? 'line' : undefined}
      title={t('deploymentTelemetry.product.unavailable')}
      diagnosticCode={props.failure.code}
      diagnosticDetail={props.failure.detail}
      action={props.onRetry ? { label: t('common.retry'), onPress: props.onRetry } : undefined}
    />
  ) : null;
  const body = (() => {
    if (!data) {
      return unavailable ?? (
        <SurfaceStateCard
          testID={`${testID}.reading`}
          kind="loading"
          size="line"
          title={t('deploymentTelemetry.product.reading')}
        />
      );
    }
    if (data.readiness !== 'receiving') {
      return (
        <ProductOnboarding
          machine={props.collectorName}
          endpoint={props.endpoint}
          redeployRequired={data.readiness === 'redeploy_required'}
          testID={`${testID}.onboarding`}
        />
      );
    }
    return null;
  })();
  if (body) {
    return (
      <View
        style={styles.page}
        testID={testID}
        onLayout={(event) =>
          setWidth(Math.round(event.nativeEvent.layout.width))
        }
      >
        {/* Stored events can still be exported and erased after the plan has lapsed. */}
        {props.range || (props.failure?.code === 'hosted_analytics_not_included' && moreMenu) ? (
          <View style={[styles.pageInset, styles.topLine, props.range ? null : styles.topLineEnd]}>
            {rangeOf(phone)}
            {moreMenu}
          </View>
        ) : null}
        {body}
      </View>
    );
  }
  const ready = data!;
  const impact =
    impactState.kind === 'open' && impactState.impact.kind === 'compared'
      ? impactState.impact
      : null;
  const commitDiff = impact ? props.renderCommitDiff?.(impact) : null;
  const inconclusive =
    impactState.kind === 'open' && impactState.impact.kind === 'inconclusive'
      ? impactState.impact
      : null;
  const eachSide = impact
    ? t('deploymentTelemetry.product.impact.eachSide', {
        window: formatProductWindow(impact.windowMs, locale),
      })
    : null;
  const release =
    filters.flatMap((entry) => (entry.dimension === 'release' ? [entry] : []))[0] ?? null;
  const filteredEmpty = filters.length > 0 && ready.totalEvents === 0;
  const allReleases = t('deploymentTelemetry.product.filter.allReleases');
  const releaseTestID = `${testID}.release`;
  const releaseOptions = () => [
    { id: ALL_RELEASES, label: allReleases },
    ...[...new Set([...(releases ?? []), ...(release ? [release.value] : [])])].map(version => ({
      id: version,
      label: version,
    })),
  ];
  const selectRelease = (id: string) => onFiltersChange(
    id === ALL_RELEASES
      ? removeProductFilter(filters, 'release')
      : setProductFilter(filters, { dimension: 'release', operator: 'is', value: id }),
  );
  const filterRail = filters.length > 0 ? (
    <>
      <HorizontalScrollableRow
        testID={`${testID}.filter-rail`}
        containerStyle={styles.tokens}
        fadeColor={theme.colors.surface.base}
        indicatorColor={theme.colors.text.secondary}
      >
        <CollectionConditionTokens filter={filter} testIDPrefix={`${testID}.token`} singleLine />
      </HorizontalScrollableRow>
      <View style={styles.keep}>
        <TextLinkButton
          testID={`${testID}.clear-all`}
          label={t('deploymentTelemetry.product.filter.clearAll')}
          tone="quiet"
          size="meta"
          onPress={() => onFiltersChange([])}
        />
      </View>
    </>
  ) : null;
  const liveSign = ready.live || props.onLiveOpenChange ? (
    <ProductLiveNowButton
      live={ready.live}
      lastEventAt={ready.lastEventAt}
      onOpenChange={props.onLiveOpenChange}
      failure={props.liveFailure}
      onRetry={props.onLiveRetry}
      now={props.now}
      scopeName={props.environmentName}
      locale={locale}
      phone={phone}
      testID={`${testID}.live`}
    />
  ) : ready.lastEventAt !== null ? (
    <Text variant="meta" style={styles.quiet} numberOfLines={1}>
      {t('deploymentTelemetry.product.live.lastEvent', {
        age: formatRelativeTimeShort(ready.lastEventAt, props.now),
      })}
    </Text>
  ) : null;
  const filterLine = impact ? (
    <View style={styles.filterLine} testID={`${testID}.impact-line`}>
      {/* The versions and the way back keep their width; only the explanation gives way on a narrow line. */}
      <Text
        variant="meta"
        style={[styles.mono, styles.keep]}
        numberOfLines={1}
      >{`${impact.before.version} → ${impact.after.version}`}</Text>
      <Text variant="meta" style={[styles.quiet, styles.give]} numberOfLines={1}>
        {phone ? eachSide : `${eachSide} · ${t('deploymentTelemetry.product.impact.everyCard')}`}
      </Text>
      <View style={styles.keep}>
        <TextLinkButton
          testID={`${testID}.back-to-trend`}
          label={t('deploymentTelemetry.product.impact.backToTrend')}
          tone="quiet"
          size="meta"
          onPress={closeImpact}
        />
      </View>
    </View>
  ) : (
    <View style={styles.filterLine} testID={`${testID}.filter-line`}>
      <CollectionFilterMenu
        filter={filter}
        trigger="well"
        activeCount={filters.length}
        testID={`${testID}.filter-menu`}
      />
      {readReleaseChoices || release || (releases?.length ?? 0) > 0 ? (
        <SelectionListFilterChip
          filter={{
            id: releaseTestID,
            testID: releaseTestID,
            label: t('deploymentTelemetry.product.filter.release'),
            valueLabel: release
              ? `${release.operator === 'is_not' ? `${labels.operators.is_not} ` : ''}${release.value}`
              : allReleases,
            selectedId: release?.value ?? ALL_RELEASES,
            open: releaseMenuOpen,
            onOpenChange: setReleaseMenuOpen,
            ...(readReleaseChoices ? {
              renderPopoverContent: ({ close, maxHeight }) => (
                <SelectionList
                  rootStep={{
                    id: `filter:${releaseTestID}`,
                    sections: [{
                      kind: 'static',
                      id: `filter:${releaseTestID}:options`,
                      options: releaseOptions().map(option => ({ ...option, testID: `${releaseTestID}:${option.id}` })),
                    }],
                  }}
                  selectedOptionId={release?.value ?? ALL_RELEASES}
                  onSelect={(id) => { close(); selectRelease(id); }}
                  onRequestClose={close}
                  listAccessibilityLabel={t('deploymentTelemetry.product.filter.release')}
                  maxHeight={maxHeight}
                  pinnedRow={releasePages.failure || releasePages.loadMore
                    ? <ProductChoicePageAction {...releasePages} /> : undefined}
                  currentUiContextForegroundOverlay
                  testID={`${releaseTestID}.list`}
                  disableTransitions
                />
              ),
            } : { options: releaseOptions(), onChange: selectRelease }),
          }}
        />
      ) : null}
      {phone ? null : filterRail}
    </View>
  );
  // Two by two, the cards with nothing measured stand together below the others: a one-sentence card beside a full one
  // leaves a hole. Read from each card's first list, so choosing another tab never moves the card under the pointer.
  const measured = ({ card }: typeof shownCards[number]) =>
    card.list(ready.breakdowns, card.segments[0]!).rows.length > 0;
  const gridCards = !twoUp || impact ? shownCards
    : [...shownCards.filter(measured), ...shownCards.filter(entry => !measured(entry))];
  return (
    <View
      style={styles.page}
      testID={testID}
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
    >
      {/* One line picks what the numbers are about. On a phone, who is there and the filters set stand under it. */}
      <View style={[styles.pageInset, styles.topLine]}>
        {filterLine}
        <View style={styles.topActions}>
          {phone ? null : refreshSign}
          {phone ? null : liveSign}
          {phone && impact ? null : rangeOf(phone || filters.length > 0 || impact !== null)}
          {moreMenu}
        </View>
      </View>
      {phone && !impact && (liveSign || filterRail) ? (
        <View style={[styles.pageInset, styles.underLine]}>
          {liveSign ? <View style={styles.keep}>{liveSign}</View> : null}
          {filterRail ?? refreshSign}
        </View>
      ) : null}
      {ready.offlineSince !== null ? (
        <View style={styles.pageInset}>
          <Text variant="meta" style={styles.quiet} testID={`${testID}.offline`}>
            {t('deploymentTelemetry.product.filter.showingUntil', {
              time: formatWithCachedDateTimeFormatter(
                ready.offlineSince,
                locale,
                { hour: 'numeric', minute: '2-digit' },
              ),
            })}
          </Text>
          {unavailable}
        </View>
      ) : null}
      {filteredEmpty ? (
        <View style={styles.emptyLine} testID={`${testID}.filtered-empty`}>
          <Text variant="meta" style={styles.quiet}>
            {t('deploymentTelemetry.product.filter.empty', {
              window: props.window.label,
            })}
          </Text>
          <TextLinkButton
            label={t('deploymentTelemetry.product.filter.clear')}
            size="meta"
            onPress={() => onFiltersChange([])}
            testID={`${testID}.clear-filters`}
          />
        </View>
      ) : null}
      <TelemetryCard testID={`${testID}.hero`} title={null}>
        <View style={styles.hero}>
          <ProductKpiStrip
            kpis={ready.kpis}
            selected={metric}
            onSelect={setMetric}
            windowLabel={props.window.label}
            locale={locale}
            actorsAvailable={ready.actorsAvailable}
            impact={impact}
            diffOpen={diffOpen}
            onToggleDiff={commitDiff ? () => setDiffOpen((open) => !open) : null}
            testID={`${testID}.kpi`}
          />
          {inconclusive ? (
            <SurfaceStateCard
              testID={`${testID}.inconclusive`}
              kind="empty"
              size="line"
              title={
                inconclusive.reason === 'previous_deployment_required'
                  ? t(
                      'deploymentTelemetry.product.impact.reasons.previous_deployment_required',
                      { name: props.environmentName },
                    )
                  : inconclusive.reason === 'observation_window_empty'
                    ? t(
                        'deploymentTelemetry.product.impact.reasons.observation_window_empty',
                        {
                          version: inconclusive.version,
                          age: formatRelativeTimeShort(
                            props.now - inconclusive.sinceMs,
                            props.now,
                          ),
                        },
                      )
                    : inconclusive.reason === 'previous_window_incomplete' ? t(
                        'deploymentTelemetry.product.impact.reasons.previous_window_incomplete',
                        {
                          previous: inconclusive.previousVersion ?? '',
                          version: inconclusive.version,
                          live: formatProductWindow(
                            inconclusive.previousLiveMs ?? 0,
                            locale,
                          ),
                        },
                      ) : t('deploymentTelemetry.product.unavailable')
              }
              diagnosticCode={inconclusive.reason}
              action={{
                label: t('deploymentTelemetry.product.impact.backToTrend'),
                onPress: closeImpact,
              }}
            />
          ) : impactState.kind === 'failed' ? (
            <SurfaceStateCard
              testID={`${testID}.impact-failed`}
              kind="unavailable"
              size="line"
              title={t('deploymentTelemetry.product.unavailable')}
              reason={telemetryCompareRecoveryReason(impactState.code)}
              diagnosticCode={impactState.code}
              action={{
                label: t('deploymentTelemetry.product.impact.backToTrend'),
                onPress: closeImpact,
              }}
            />
          ) : null}
          {props.receiptFailure ? (
            <SurfaceStateCard kind="unavailable" size="line" title={t('deploymentTelemetry.product.unavailable')}
              diagnosticCode={props.receiptFailure}
              action={props.onRetry ? { label: t('common.retry'), onPress: props.onRetry } : undefined} />
          ) : null}
          {!impact || impact.trend.length > 0 ? (
            <ProductTrendChart
              metric={metric}
              trend={ready.trend}
              reading={ready.kpis.some((kpi) => kpi.id === metric && kpi.reading)}
              bucketMs={ready.trendBucketMs}
              markers={ready.markers}
              form={form}
              onFormChange={setForm}
              vsPrevious={vsPrevious}
              onVsPreviousChange={setVsPrevious}
              impact={impact}
              onPressRelease={onPressRelease}
              onCloseImpact={closeImpact}
              offlineSince={ready.offlineSince}
              now={props.now}
              locale={locale}
              phone={phone}
              testID={`${testID}.trend`}
            />
          ) : null}
          {commitDiff && diffOpen ? (
            <View testID={`${testID}.commit-diff`}>
              {commitDiff}
            </View>
          ) : null}
        </View>
      </TelemetryCard>
      <View style={[styles.cards, twoUp ? styles.cardsTwoUp : null]}>
        {gridCards.map(({ card, segment, loaded }) => (
          <View key={card.id} style={twoUp ? styles.half : null}>
            <TelemetryCard testID={`${testID}.card.${card.id}`} title={null} inGrid>
              <ProductBreakdownCard
                card={card}
                breakdowns={ready.breakdowns}
                segment={impact ? card.segments[0]! : segment}
                onSelectSegment={(segment) => setBreakdownSegments((current) => ({ ...current, [card.id]: segment }))}
                readBreakdown={readBreakdown}
                loaded={impact ? undefined : loaded}
                onLoad={onBreakdownLoaded}
                onCreateView={onCreateView && impactState.kind === 'closed' && ready.actorsAvailable ? createBreakdownView : undefined}
                createViewBusy={actionBusy}
                filters={filters}
                onFilter={onFilter}
                locale={locale}
                impact={
                  impact && eachSide
                    ? {
                        rows: impact.rows[card.id] ?? null,
                        eachSide,
                        devices: impact.devices,
                      }
                    : null
                }
                testID={`${testID}.${card.id}`}
              />
            </TelemetryCard>
          </View>
        ))}
      </View>
      <TelemetryCard testID={`${testID}.card.funnel`} title={null}>
        <ProductFunnelCard
          funnel={ready.funnel}
          actorsAvailable={ready.actorsAvailable}
          windowLabel={props.window.label}
          impact={impact}
          eachSide={eachSide}
          locale={locale}
          phone={phone}
          onFilter={onFilter}
          funnels={ready.funnels ?? NO_FUNNELS}
          activeFunnelId={ready.activeFunnelId ?? null}
          onSelectFunnel={props.onSelectFunnel}
          onSaveFunnel={props.onSaveFunnel}
          onDeleteFunnel={props.onDeleteFunnel ?? null}
          onReloadFunnel={props.onReloadFunnel}
          status={props.funnelStatus}
          onRetry={props.onRetryFunnel}
          readEventNames={props.readEventNames}
          testID={`${testID}.funnel`}
        />
      </TelemetryCard>
      <TelemetryCard testID={`${testID}.card.retention`} title={null}>
        <ProductRetentionCard
          retention={props.retention}
          overviewActorsAvailable={ready.actorsAvailable}
          locale={locale}
          phone={phone}
          onRetry={props.onRetentionRetry}
          testID={`${testID}.retention`}
        />
      </TelemetryCard>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { gap: theme.space.s12 },
  pageInset: { paddingHorizontal: theme.space.s16 },
  topLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  topLineEnd: { justifyContent: 'flex-end' },
  underLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 28 },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    flexShrink: 0,
  },
  refreshSign: { width: 14, height: 14 },
  // The filter line keeps one height whatever is on, so nothing below moves (BRIEF §12).
  filterLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    minHeight: 36,
    flexShrink: 1,
    minWidth: 0,
  },
  tokens: { flex: 1, minWidth: 0 },
  keep: { flexShrink: 0 },
  give: { flexShrink: 1, minWidth: 0 },
  quiet: { color: theme.colors.text.secondary },
  mono: { ...Typography.mono(), color: theme.colors.text.primary },
  emptyLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s16,
  },
  hero: { gap: theme.space.s16 },
  // The grid holds the page inset once, so its gap is the same across and down.
  cards: { gap: theme.space.s12, marginHorizontal: PAGE_LIST_METRICS.sheetInsetPx },
  cardsTwoUp: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  // Under half, so two cards and the grid's one gap share a line; growing closes the rest.
  half: { flexBasis: '45%', flexGrow: 1, minWidth: 0 },
}));
