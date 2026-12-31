import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { MachineManagedInventorySection } from '@/components/machines/page/MachineManagedInventorySection';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { SERVICES_ROUTE } from '@/components/projects/deployments/deploymentNavigation';
import { ServiceCheckList, useServiceCheckSelection, type ServiceCheckSelection } from '@/components/projects/deployments/ServiceCheckList';
import { useServiceCheckIdleObservers } from '@/components/projects/deployments/useServiceCheckOfflineObservers';
import {
  servicesFamilyCoverage,
  servicesFamilyMore,
} from '@/components/projects/deployments/ServicesChecks';
import { SharedServiceCheckState } from '@/components/projects/deployments/SharedServiceCheckState';
import { MetricCheckActionsContext, metricCheckListRows, metricCheckSummary, type MetricCheckListRow } from '@/components/projects/deployments/metricCheckRows';
import { useSharedServiceChecks, type ServiceCheckRow, type SharedServiceChecks } from '@/components/projects/deployments/sharedServiceChecks';
import { ServicesPaging } from '@/components/projects/deployments/ServicesViews';
import {
  serviceCheckMonitorSummary,
  type ServiceCheckMonitorSummary,
} from '@/components/projects/deployments/serviceCheckPresentation';
import {
  isConfiguredCheckResultsPartial,
  type ManagedConfiguredCheckRow,
} from '@/components/store/inventory/managedOperationalInventory';
import type { ManagedInventorySectionsState } from '@/components/store/inventory/ManagedInventorySections';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { useProjectSourceNames } from '@/components/projects/sources/useProjectSources';
import { monitoringMetricCheckActions, useMonitoringMetricCheckHistory, useMetricChecksNamedByView, useMonitoringMetricChecks } from '@/components/workflows/checks/monitoringMetricChecks';
import { useMetricCheckLooks } from '@/components/workflows/checks/useMetricCheckLooks';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { MonitoringAddCheck, showAddressCheckSheet } from './MonitoringAddCheck';
import { useMonitoringCheckFilter, type MonitoringCheckFilter } from './useMonitoringCheckFilter';

const m = 'projects.deployments.monitoring' as const;
const CHECK_KINDS = ['configuredCheck'] as const;
const NO_OPEN = () => {};
export type MonitoringView = 'list' | 'grid';
/** The checks of numbers beside the others, with their looks already joined, and whether they could be read. */
export type MonitoringMetrics = Readonly<{
  /** All of them, also those the filter hides. */
  all: readonly MetricCheckListRow[];
  shown: readonly MetricCheckListRow[];
  status: 'loading' | 'ready' | 'unavailable';
  retry: () => void;
}>;
const NO_METRICS: MonitoringMetrics = Object.freeze({ all: Object.freeze([]), shown: Object.freeze([]), status: 'ready', retry: () => {} });
/** Room for the numbers while they are read beside checks that already stand. */
const PENDING_METRIC_ROWS = 2;

/**
 * Monitoring (MONITOR-LAB-1115 B): whether everything the person runs is up. The glance line says what is down,
 * degraded and passing; the checks that need the person stand first, then the rest, each drawn by the one Checks row
 * (bars, response, 30-day uptime, state). It reads the Account's saved Checks through the managed inventory (the
 * Services Checks view's own read) and decides no fact itself. A Check opens beside the page or as its page.
 */
export function MonitoringScreen() {
  const lifetime = useActiveServerAccountScopeLifetime();
  const presented = useLayoutPresentationActive();
  const scope = lifetime?.scope ?? null;
  const query = React.useMemo(
    () => ({
      scope,
      machine: null,
      projectKey: null,
      presented,
      kinds: CHECK_KINDS,
      // The one Checks home lists every saved Check, following Automation pages by itself (no Show more).
      completeConfiguredChecks: true,
    }),
    [presented, scope],
  );
  // What colleagues set up on the Environments this person can open (D42), beside their own.
  const shared = useSharedServiceChecks(lifetime, null, presented);
  const [view, setView] = React.useState<MonitoringView>('list');
  const { selection, details, closeCheck } = useServiceCheckSelection(true);
  const title = t(`${m}.title`);
  const mainColumn = React.useMemo(
    () => ({
      hideLabel: t('panes.mainColumn.hidePage', { title }),
      showLabel: t('panes.mainColumn.showPage', { title }),
      identity: { name: title },
    }),
    [title],
  );
  return (
    <DetailsPaneHost
      testID="monitoring.detailPane"
      mainColumn={mainColumn}
      onCloseDetails={closeCheck}
      details={details}
      main={
        <ItemList testID="monitoring" pageColumn="wide">
          <MachineManagedInventorySection
            query={query}
            groupBy="kind"
            openKey={null}
            onOpenChange={NO_OPEN}
          >
            {(state) => (
              <MonitoringSectionBody
                state={state}
                shared={shared}
                lifetime={lifetime}
                presented={presented}
                view={view}
                onView={setView}
                selection={selection}
              />
            )}
          </MachineManagedInventorySection>
        </ItemList>
      }
    />
  );
}

function MonitoringSectionBody(
  props: Readonly<{
    state: ManagedInventorySectionsState;
    shared: SharedServiceChecks;
    lifetime: ServerAccountScopeLifetime | null;
    presented: boolean;
    view: MonitoringView;
    onView: (view: MonitoringView) => void;
    selection: ServiceCheckSelection;
  }>,
) {
  const { state, shared, lifetime, presented } = props;
  const scope = lifetime?.scope ?? null;
  const rows = React.useMemo(
    () =>
      state.rows.filter(
        (row): row is ManagedConfiguredCheckRow =>
          row.kind === 'configuredCheck',
      ),
    [state.rows],
  );
  const family = state.families.find(
    (candidate) => candidate.kind === 'configuredCheck',
  );
  const hasRows = rows.length > 0;
  const pending = React.useMemo(
    () =>
      servicesFamilyCoverage(
        family,
        hasRows,
        'monitoring.checks',
        isConfiguredCheckResultsPartial,
      ),
    [family, hasRows],
  );
  const more = React.useMemo(
    () => servicesFamilyMore(family, isConfiguredCheckResultsPartial),
    [family],
  );
  const checks = React.useMemo<readonly ServiceCheckRow[]>(
    () => shared.rows.length > 0 ? [...rows, ...shared.rows] : rows,
    [rows, shared.rows],
  );
  const numbers = useMonitoringMetricChecks(lifetime, presented);
  const numberRows = useMetricChecksNamedByView(numbers.rows, lifetime, presented);
  const projectNames = useMetricCheckProjectNames(numberRows, lifetime, presented);
  const filter = useMonitoringCheckFilter(checks, numberRows, projectNames);
  // Only what the filter shows has its last looks read.
  const history = useMonitoringMetricCheckHistory(lifetime, filter.shownMetrics, presented);
  const looks = useMetricCheckLooks(filter.shownMetrics, history, lifetime, presented);
  const metrics = React.useMemo((): MonitoringMetrics => ({
    all: scope ? metricCheckListRows(scope, numberRows, history, looks) : NO_METRICS.all,
    shown: scope ? metricCheckListRows(scope, filter.shownMetrics, history, looks) : NO_METRICS.shown,
    status: numbers.status,
    retry: numbers.retry,
  }), [filter.shownMetrics, history, looks, numbers.retry, numberRows, numbers.status, scope]);
  const actions = React.useMemo(() => lifetime && monitoringMetricCheckActions(lifetime, numbers.hostedSigner), [lifetime, numbers.hostedSigner]);
  return (
    <MetricCheckActionsContext.Provider value={actions}>
      <MonitoringBody
        rows={rows}
        shared={shared}
        scope={scope}
        view={props.view}
        onView={props.onView}
        selection={props.selection}
        pending={pending}
        reading={!hasRows && pending !== null}
        more={more}
        metrics={metrics}
        filter={filter}
      />
    </MetricCheckActionsContext.Provider>
  );
}

/** The names of the Projects these checks belong to, for the filter. */
function useMetricCheckProjectNames(
  rows: ReturnType<typeof useMonitoringMetricChecks>['rows'],
  lifetime: ServerAccountScopeLifetime | null,
  presented: boolean,
): ReadonlyMap<string, string> {
  const ids = React.useMemo(() => [...new Set(rows.flatMap((row) => row.projectId ?? []))].sort(), [rows]);
  const names = useProjectSourceNames(lifetime, ids, presented);
  return React.useMemo(() => new Map(ids.flatMap((id, index) => {
    const name = names[index];
    return name ? [[id, name] as const] : [];
  })), [ids, names]);
}

/** The page under its shell: exported so the dev specimen draws the real page over fixture rows. */
export const MonitoringBody = React.memo(function MonitoringBody(
  props: Readonly<{
    rows: readonly ManagedConfiguredCheckRow[];
    /** The checks other people set up on shared Environments. */
    shared?: SharedServiceChecks;
    scope: ServerAccountScope | null;
    view: MonitoringView;
    onView: (view: MonitoringView) => void;
    selection: ServiceCheckSelection;
    pending: React.ReactNode | null;
    reading: boolean;
    more: (() => unknown) | null;
    metrics?: MonitoringMetrics;
    filter?: MonitoringCheckFilter;
  }>,
) {
  const router = useRouter();
  const { shared, filter, metrics = NO_METRICS } = props;
  const rows = React.useMemo<readonly ServiceCheckRow[]>(
    () => shared && shared.rows.length > 0 ? [...props.rows, ...shared.rows] : props.rows,
    [props.rows, shared],
  );
  const offlineObservers = useServiceCheckIdleObservers(rows, props.scope);
  const total = rows.length + metrics.all.length;
  const shownKeys = filter?.shownKeys ?? null;
  const shownRows = React.useMemo(() => shownKeys === null ? rows : rows.filter((row) => shownKeys.has(row.key)), [rows, shownKeys]);
  // The glance line counts the rows under it, so its numbers and the sections agree, also while a filter hides some.
  const summary = React.useMemo(
    () => serviceCheckMonitorSummary(shownRows, offlineObservers),
    [shownRows, offlineObservers],
  );
  const numbers = React.useMemo(() => metricCheckSummary(metrics.shown), [metrics.shown]);
  // A number says no more than that it needs the person: the line then counts its whole section, addresses included.
  const needYou = numbers.needsYou.size === 0 ? 0 : numbers.needsYou.size
    + shownRows.filter((row) => row.kind !== 'sharedCheck' && summary.needsYou.has(row.key)).length;
  // Nothing is said to be missing while a colleague's checks may still arrive, or could not be read.
  const awaitingShared = shared !== undefined && shared.pending && total === 0 && !props.reading;
  const empty = total === 0 && !props.reading && !awaitingShared && !shared?.issues.length && metrics.status === 'ready';
  const openServices = React.useCallback(
    () => router.push(SERVICES_ROUTE as never),
    [router],
  );
  const deployments = {
    label: t(`${m}.openServices`),
    onPress: openServices,
    testID: 'monitoring.empty.openServices',
  };
  // A check this page adds runs on the Home, so it needs no computer; an app's own page adds one a Machine runs.
  const lifetime = useActiveServerAccountScopeLifetime();
  const offer = useActiveHomeAlwaysOnOffer(props.scope?.serverId ?? null);
  const homeChecks = offer.kind !== 'unavailable';
  const addCheck = lifetime && homeChecks ? () => showAddressCheckSheet(lifetime) : null;
  return (
    <>
      <MainScreenHeader
        testID="monitoring.header"
        title={t(`${m}.title`)}
        alwaysShowTitle
        description={t(`${m}.description`)}
        actions={
          empty ? undefined : (
            <>
              {filter && total > 0 ? filter.filterButton : null}
              {lifetime ? <MonitoringAddCheck lifetime={lifetime} homeChecks={homeChecks} /> : null}
            </>
          )
        }
        conditions={filter?.tokenRow}
        band={
          empty ? null : (
            <MonitoringBand
              summary={summary}
              numbers={numbers}
              needYou={needYou}
              view={props.view}
              onView={props.onView}
            />
          )
        }
      />
      {props.pending}
      {empty ? (
        <EmptyState
          testID="monitoring.empty"
          layout="page"
          scene="nothingListening"
          title={t(`${m}.emptyTitle`)}
          subtitle={
            [offer.kind === 'unavailable'
              ? t(`${m}.emptyBody`)
              : t(`${m}.homeCheck.emptyBody`, { home: offer.homeName }), t(`${m}.metric.emptyNumber`)].join(' ')
          }
          {...(addCheck
            ? {
                primaryAction: {
                  label: t('projects.deployments.settingsSections.addCheck'),
                  onPress: addCheck,
                  testID: 'monitoring.empty.addCheck',
                },
                secondaryAction: deployments,
              }
            : { primaryAction: deployments })}
        />
      ) : total > 0 && shownRows.length === 0 && metrics.shown.length === 0 && filter ? (
        <ItemGroup surface="none" header="none">
          <SurfaceStateCard testID="monitoring.noMatch" size="line" kind="empty" title={t(`${m}.metric.noMatch`)}
            action={{ label: t('usage.board.page.clearFiltersLabel'), onPress: filter.clear, testID: 'monitoring.noMatch.clear' }} />
        </ItemGroup>
      ) : total > 0 ? (
        <>
          <ServiceCheckList
            testID="monitoring.checks"
            rows={shownRows}
            metrics={metrics.shown}
            scope={props.scope}
            offlineObservers={offlineObservers}
            selection={props.selection}
            accessibilityLabel={t(`${m}.checks`)}
            grouping="attention"
            presentation={props.view}
          />
          <ServicesPaging testID="monitoring.checks.paging" more={props.more} />
        </>
      ) : null}
      {metrics.status === 'loading' && !props.reading ? (
        <ItemGroup surface="none" header="none"><SkeletonRows rows={PENDING_METRIC_ROWS} testID="monitoring.metrics.loading" /></ItemGroup>
      ) : null}
      {metrics.status === 'unavailable' ? (
        <ItemGroup surface="none" header="none">
          <SurfaceStateCard testID="monitoring.metrics.unavailable" size="line" kind="unavailable" title={t(`${m}.metric.readFailed`)}
            action={{ label: t('common.retry'), onPress: metrics.retry, testID: 'monitoring.metrics.retry' }} />
        </ItemGroup>
      ) : null}
      {shared && !props.reading ? (
        <SharedServiceCheckState testID="monitoring.shared" checks={shared} rows={awaitingShared ? 3 : shared.expected} />
      ) : null}
    </>
  );
});

/** The glance line (lab `.glance`): the worst state leads, larger and in its tone; then the rest, quietly. Then List | Cards. */
function MonitoringBand(
  props: Readonly<{
    summary: ServiceCheckMonitorSummary;
    numbers: ReturnType<typeof metricCheckSummary>;
    /** How many rows stand under Needs you, once a number is among them. */
    needYou: number;
    view: MonitoringView;
    onView: (view: MonitoringView) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const { summary, numbers, needYou } = props;
  const passing = summary.passing + numbers.passing;
  const parts = [
    needYou > 0
      ? {
          key: 'needYou',
          text: t(`${m}.metric.needYou`, { count: needYou }),
          color: theme.colors.state.warning.textForeground,
        }
      : null,
    summary.down > 0
      ? {
          key: 'down',
          text: t(`${m}.glanceDown`, { count: summary.down }),
          color: theme.colors.state.danger.textForeground,
        }
      : null,
    summary.degraded > 0
      ? {
          key: 'degraded',
          text: t(`${m}.glanceFailing`, { count: summary.degraded }),
          color: theme.colors.state.warning.textForeground,
        }
      : null,
    passing > 0
      ? {
          key: 'passing',
          text: t(`${m}.glancePassing`, { count: passing }),
          color: theme.colors.text.secondary,
        }
      : null,
    summary.notChecked > 0
      ? {
          key: 'notChecked',
          text: t(`${m}.glanceNotChecked`, { count: summary.notChecked }),
          color: theme.colors.text.secondary,
        }
      : null,
    numbers.paused > 0
      ? {
          key: 'paused',
          text: t(`${m}.metric.glancePaused`, { count: numbers.paused }),
          color: theme.colors.text.secondary,
        }
      : null,
  ].filter((part): part is NonNullable<typeof part> => part !== null);
  const tabs = React.useMemo(
    () => [
      {
        id: 'list' as const,
        label: t(`${m}.viewList`),
        icon: (
          <Icon
            name="list"
            size={ICON_SIZE.sm}
            color={theme.colors.text.secondary}
          />
        ),
      },
      {
        id: 'grid' as const,
        label: t(`${m}.viewCards`),
        icon: (
          <Icon
            name="squares-four"
            size={ICON_SIZE.sm}
            color={theme.colors.text.secondary}
          />
        ),
      },
    ],
    [theme.colors.text.secondary],
  );
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s16,
        // The headline has air of its own between the title and the table (Agents at Work story 9).
        paddingTop: phone ? 0 : theme.space.s8,
        paddingBottom: theme.space.s8,
      }}
    >
      <View
        testID="monitoring.glance"
        style={{
          flexDirection: 'row',
          alignItems: 'baseline',
          flexWrap: 'wrap',
          columnGap: theme.space.s24,
          rowGap: theme.space.s4,
          // Words stand under the title; the counts take a second line before List | Cards leaves its place.
          paddingLeft: PAGE_LIST_METRICS.headingOpticalInsetPx,
          flex: 1,
          minWidth: 0,
        }}
      >
        {parts.map((part, index) => (
          <Text
            key={part.key}
            testID={`monitoring.glance.${part.key}`}
            variant={index === 0 && part.key !== 'passing' ? 'title' : 'label'}
            style={{
              color:
                index === 0 && part.key !== 'passing'
                  ? part.color
                  : part.key === 'passing'
                    ? theme.colors.text.primary
                    : part.color,
              fontVariant: ['tabular-nums'],
            }}
          >
            {part.text}
          </Text>
        ))}
      </View>
      <SegmentedTabBar<MonitoringView>
        role="radiogroup"
        tabs={tabs}
        activeTabId={props.view}
        onSelectTab={props.onView}
        testIDPrefix="monitoring.view"
        accessibilityLabel={t(`${m}.viewLabel`)}
        segmentSizing="content"
      />
    </View>
  );
}
