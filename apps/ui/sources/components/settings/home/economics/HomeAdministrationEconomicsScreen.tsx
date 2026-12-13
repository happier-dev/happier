import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HomeEconomicsPeriodV1 } from '@happier-dev/protocol/home/economics';
import {
  AlignedStatementList,
  AlignedStatementRow,
} from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { homeAdministrationAccountPath, homeAdministrationPlansPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { deliverUsageTextDocument } from '@/components/settings/usage/usageExportFile';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import type { SelectionListFilter } from '@/components/ui/selectionList/_types';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
  fetchHomeEconomicsCsv,
  fetchHomeEconomicsOverview,
  type HomeEconomicsOverviewRead,
} from '@/sync/api/home/apiHomeEconomics';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import {
  buildHomeEconomicsStatement,
  listHomeEconomicsMonths,
  type HomeEconomicsLine,
  type HomeEconomicsMonth,
} from './homeEconomicsStatement';
import { HomeEconomicsAccountPeriod, HomeEconomicsAccounts, useHomeEconomicsAccountName } from './HomeEconomicsAccounts';
import { HomeEconomicsAlerts, HomeEconomicsGroups } from './HomeEconomicsAnalysisViews';
import { HomeEconomicsFixedCosts, showFixedCostSheet, useHomeEconomicsFixedCosts } from './HomeEconomicsFixedCosts';
import { HomeEconomicsRates } from './HomeEconomicsRates';
import { useHomeEconomicsAnalysis } from './useHomeEconomicsAnalysis';

type EconomicsTab = 'overview' | 'byPlan' | 'cohorts' | 'accounts' | 'costs' | 'alerts';
type CostsView = 'breakdown' | 'rates' | 'fixed';

type PeriodState = Readonly<{
  status: 'loading' | 'settled';
  read: HomeEconomicsOverviewRead | null;
}>;
const LOADING: PeriodState = { status: 'loading', read: null };

/**
 * One month's read, when the page opens or the month changes; nothing polls. A month read before keeps its answer
 * while it is read again (Retry), so the figures never flash away.
 */
export function useHomeEconomicsOverview(
  scope: ServerAccountScope,
  month: HomeEconomicsMonth,
  enabled: boolean,
  /** Bumped when a fixed cost changed: the statement counts them, so the month reads again. */
  revision = 0,
) {
  const [byMonth, setByMonth] = React.useState<
    ReadonlyMap<string, PeriodState>
  >(() => new Map());
  const [attempt, setAttempt] = React.useState(0);
  const { fromDay, toDay, key } = month;
  React.useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    setByMonth((previous) =>
      new Map(previous).set(key, {
        status: 'loading',
        read: previous.get(key)?.read ?? null,
      }),
    );
    fetchHomeEconomicsOverview({
      scope,
      period: { fromDay, toDay },
      signal: controller.signal,
    })
      .catch((): HomeEconomicsOverviewRead => ({ kind: 'failed' }))
      .then((read) => {
        if (controller.signal.aborted) return;
        setByMonth((previous) => {
          const last = previous.get(key)?.read ?? null;
          // A failed re-read keeps the figures already shown.
          return new Map(previous).set(key, {
            status: 'settled',
            read:
              read.kind === 'failed' && last?.kind === 'ready' ? last : read,
          });
        });
      });
    return () => controller.abort();
  }, [enabled, scope, fromDay, toDay, key, attempt, revision]);
  const retry = React.useCallback(() => setAttempt((value) => value + 1), []);
  return { state: byMonth.get(key) ?? LOADING, retry };
}

/** Where the page stands: its tab, the Costs view inside it, and the Account opened from Accounts. */
type EconomicsPlace = Readonly<{ tab: EconomicsTab; costs: CostsView; accountId: string | null }>;
const START: EconomicsPlace = { tab: 'overview', costs: 'breakdown', accountId: null };

/**
 * Economics (owner console, lab cloud-admin-1205 `aeEcon`, Phase C F4): what a Happier Cloud Home earned in a month,
 * what it cost to run and what is left, in six views (Overview, By plan, Cohorts, Accounts, Costs, Alerts). Owners
 * only, and only on a Home that sells plans; every figure comes from the Home's period sources and nothing is
 * estimated here. The month and Export CSV are the page's own actions; an opened Account takes the page's header.
 */
export const HomeAdministrationEconomicsScreen = React.memo(
  function HomeAdministrationEconomicsScreen(
    props: Readonly<{ serverId: string; nowMs?: number }>,
  ) {
    const months = React.useMemo(
      () => listHomeEconomicsMonths(props.nowMs ?? Date.now()),
      [props.nowMs],
    );
    const [monthKey, setMonthKey] = React.useState(months[0]!.key);
    const [place, setPlace] = React.useState<EconomicsPlace>(START);
    // A saved or removed fixed cost reads the month's entries and its statement again, wherever it was changed.
    const [fixedCostsRevision, setFixedCostsRevision] = React.useState(0);
    const fixedCostsChanged = React.useCallback(() => setFixedCostsRevision((value) => value + 1), []);
    const month = months.find((entry) => entry.key === monthKey) ?? months[0]!;
    const monthFilter = React.useMemo<SelectionListFilter>(
      () => ({
        id: 'month',
        label: t('homeGovernance.economics.month'),
        options: months.map((entry) => ({ id: entry.key, label: entry.label })),
        selectedId: month.key,
        onChange: (id: string) => setMonthKey(id),
        testID: 'home-economics-month',
      }),
      [month.key, months],
    );
    const navigate = React.useCallback((next: Partial<EconomicsPlace>) => setPlace((previous) => ({ ...previous, ...next })), []);
    const accountId = place.tab === 'accounts' ? place.accountId : null;
    return (
      <HomeAdministrationSection
        serverId={props.serverId}
        title={t('homeGovernance.economics.title')}
        description={t('homeGovernance.pages.economics')}
        renderHeader={accountId ? (context) => (
          <EconomicsAccountHeader context={context} month={month} accountId={accountId}
            monthFilter={monthFilter} onBack={() => navigate({ accountId: null })} />
        ) : undefined}
        pageActions={(context) =>
          context.projection.capabilities.manageHomeSettings
            ? {
                // The month is what the whole page reads; a phone keeps it under the title, not in the bar's overflow.
                actionsPlacement: 'page',
                actions: (
                  <EconomicsHeaderActions context={context} month={month} place={place} monthFilter={monthFilter}
                    onFixedCostsChanged={fixedCostsChanged} />
                ),
              }
            : {}
        }
        renderLoading={() => <EconomicsPlaceholder month={month} />}
      >
        {(context) => (
          <EconomicsBody context={context} month={month} place={place} navigate={navigate}
            fixedCostsRevision={fixedCostsRevision} onFixedCostsChanged={fixedCostsChanged} />
        )}
      </HomeAdministrationSection>
    );
  },
);

const ECONOMICS_TABS: readonly Readonly<{ id: EconomicsTab; label: () => string }>[] = [
  { id: 'overview', label: () => t('homeGovernance.economics.overviewTab') },
  { id: 'byPlan', label: () => t('homeGovernance.economics.byPlanTab') },
  { id: 'cohorts', label: () => t('homeGovernance.economics.cohortsTab') },
  { id: 'accounts', label: () => t('homeGovernance.economics.accountsTab') },
  { id: 'costs', label: () => t('homeGovernance.economics.costsTab') },
  { id: 'alerts', label: () => t('homeGovernance.economics.alertsTab') },
];

/**
 * The page's actions (lab `aeEcon-O`/`aeCosts-F`): the month every view reads and Export CSV beside it; on Fixed
 * costs the page's action is adding one, and Rates, which no month prices, has neither.
 */
function EconomicsHeaderActions(props: Readonly<{
  context: HomeAdministrationContext;
  month: HomeEconomicsMonth;
  place: EconomicsPlace;
  monthFilter: SelectionListFilter;
  onFixedCostsChanged: () => void;
}>) {
  const { context, month, place } = props;
  const costs = place.tab === 'costs';
  const rates = costs && place.costs === 'rates';
  const fixed = costs && place.costs === 'fixed';
  return (
    <View style={styles.headerActions}>
      {rates ? null : (
        <SelectionListFilterChip filter={props.monthFilter} currentUiContextCommandScope={props.monthFilter.testID} />
      )}
      {fixed ? (
        <RoundButton size="small" testID="home-economics-fixed-cost-add" leading={<Icon name="plus" size={ICON_SIZE.xs} />}
          title={t('homeGovernance.economics.fixedCostAddTitle')}
          disabled={!context.mutationsAvailable || context.approvalPending}
          onPress={() => showFixedCostSheet({ context, month, entry: null, onChanged: props.onFixedCostsChanged })} />
      ) : costs || place.tab === 'alerts' ? null : (
        <EconomicsExport key={month.key} context={context} month={month} />
      )}
    </View>
  );
}

/** An Account opened from Accounts heads the page: its name, the month it is read for, and its way back (lab `aeEcon-D`). */
function EconomicsAccountHeader(props: Readonly<{
  context: HomeAdministrationContext;
  month: HomeEconomicsMonth;
  accountId: string;
  monthFilter: SelectionListFilter;
  onBack: () => void;
}>) {
  const { context, accountId } = props;
  const router = useRouter();
  const who = useHomeEconomicsAccountName(context, accountId);
  return (
    <PageHeader
      testID="home-economics-account-header"
      alwaysShowTitle
      title={who?.name ?? ''}
      description={t('homeGovernance.economics.accountDescription', { month: props.month.label })}
      leading={<Avatar id={accountId} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={who?.avatarUrl ?? null} monogram={who?.monogram ?? null} />}
      actionsPlacement="page"
      actions={(
        <View style={styles.headerActions}>
          <RoundButton size="small" display="secondary" leading={<Icon name="caret-left" size={ICON_SIZE.xs} />} testID="home-economics-back-to-accounts"
            title={t('homeGovernance.economics.backToAccounts')} onPress={props.onBack} />
          <SelectionListFilterChip filter={props.monthFilter} currentUiContextCommandScope={props.monthFilter.testID} />
          <RoundButton size="small" display="secondary" testID="home-economics-open-person"
            title={t('homeGovernance.economics.openInPeople')}
            onPress={() => router.push(homeAdministrationAccountPath(context.scope.serverId, accountId) as never)} />
        </View>
      )}
    />
  );
}

const EconomicsBody = React.memo(function EconomicsBody(
  props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    place: EconomicsPlace;
    navigate: (next: Partial<EconomicsPlace>) => void;
    fixedCostsRevision: number;
    onFixedCostsChanged: () => void;
  }>,
) {
  const { context, month, place, navigate } = props;
  const router = useRouter();
  const isOwner = context.projection.capabilities.manageHomeSettings;
  const { state, retry } = useHomeEconomicsOverview(
    context.scope,
    month,
    isOwner,
    props.fixedCostsRevision,
  );
  const read = state.read;
  const accountId = place.tab === 'accounts' ? place.accountId : null;
  // The page keeps each tab's last answer. A tab still reads only when visible.
  const canReadTab = isOwner && read?.kind === 'ready';
  const byPlan = useHomeEconomicsAnalysis(context.scope, month, 'byPlan', canReadTab && place.tab === 'byPlan');
  const cohorts = useHomeEconomicsAnalysis(context.scope, month, 'cohorts', canReadTab && place.tab === 'cohorts');
  const accounts = useHomeEconomicsAnalysis(context.scope, month, 'accounts', canReadTab && place.tab === 'accounts' && !accountId);
  const alerts = useHomeEconomicsAnalysis(context.scope, month, 'alerts', canReadTab && place.tab === 'alerts');
  const fixedCosts = useHomeEconomicsFixedCosts(context.scope, month.key, props.fixedCostsRevision,
    canReadTab && place.tab === 'costs' && place.costs === 'fixed');
  if (!isOwner || read?.kind === 'forbidden') {
    return (
      <ItemGroup>
        <SurfaceStateCard
          testID="home-economics-forbidden"
          kind="denied"
          size="line"
          title={t('homeGovernance.forbiddenTitle')}
          reason={t('homeGovernance.economics.ownersOnly')}
        />
      </ItemGroup>
    );
  }
  if (read?.kind === 'unavailable') {
    return (
      <ItemGroup>
        <SurfaceStateCard
          testID="home-economics-unavailable"
          kind="unavailable"
          size="line"
          title={t('homeGovernance.economics.unavailableTitle')}
          reason={t('homeGovernance.economics.unavailableBody')}
        />
      </ItemGroup>
    );
  }
  if (read?.kind === 'failed') {
    return (
      <ItemGroup>
        <SurfaceStateCard
          testID="home-economics-failed"
          kind="error"
          size="line"
          title={t('homeGovernance.economics.loadFailed', {
            month: month.label,
          })}
          action={{
            testID: 'home-economics-retry',
            label: t('homeGovernance.retry'),
            onPress: retry,
            busy: state.status === 'loading',
          }}
        />
      </ItemGroup>
    );
  }
  if (read?.kind !== 'ready') return <EconomicsPlaceholder month={month} />;
  const statement = buildHomeEconomicsStatement(read.period);
  if (accountId) {
    return <HomeEconomicsAccountPeriod key={`${accountId}:${month.key}`} context={context} month={month} accountId={accountId} renderPeriod={renderAccountPeriod} />;
  }
  const costCoverageNotice = statement.incomplete ? (
    <AttentionBanner
      testID="home-economics-incomplete"
      tone="neutral"
      title={t('homeGovernance.economics.incompleteTitle')}
      description={t(month.current ? 'homeGovernance.economics.incompleteBodyCurrent' : 'homeGovernance.economics.incompleteBody')}
    />
  ) : null;
  const openFixedCosts = () => navigate({ tab: 'costs', costs: 'fixed' });
  return (
    <>
      <ItemGroup surface="none">
        <SegmentedTabBar<EconomicsTab>
          testIDPrefix="home-economics-tab"
          segmentSizing="content"
          overflow="scroll"
          tabs={ECONOMICS_TABS.map((tab) => ({ id: tab.id, label: tab.label() }))}
          activeTabId={place.tab}
          onSelectTab={(tab) => navigate({ tab, accountId: null })}
        />
      </ItemGroup>
      {place.tab === 'overview' ? (
        <EconomicsStatement month={month} statement={statement} costCoverageNotice={costCoverageNotice}
          onReviewPlans={() => router.push(homeAdministrationPlansPath(context.scope.serverId) as never)}
          onAddFixedCosts={openFixedCosts} />
      ) : null}
      {place.tab === 'byPlan' || place.tab === 'cohorts' ? <HomeEconomicsGroups month={month} view={place.tab}
        analysis={place.tab === 'byPlan' ? byPlan : cohorts} /> : null}
      {place.tab === 'accounts' ? <HomeEconomicsAccounts context={context} month={month} analysis={accounts}
        onOpenAccount={(id) => navigate({ accountId: id })} /> : null}
      {place.tab === 'costs' ? (
        <>
          <ItemGroup surface="none">
            <SegmentedTabBar<CostsView>
              testIDPrefix="home-economics-costs-view"
              segmentSizing="content"
              compact
              tabs={[
                { id: 'breakdown', label: t('homeGovernance.economics.breakdownTab') },
                { id: 'rates', label: t('homeGovernance.economics.ratesSubTab') },
                { id: 'fixed', label: t('homeGovernance.economics.fixedCosts') },
              ]}
              activeTabId={place.costs}
              onSelectTab={(costs) => navigate({ costs })}
            />
          </ItemGroup>
          {place.costs === 'breakdown' ? <EconomicsCostBreakdown month={month} statement={statement} onAddFixedCosts={openFixedCosts} /> : null}
          {place.costs === 'rates' ? <HomeEconomicsRates context={context} /> : null}
          {place.costs === 'fixed' ? (
            <HomeEconomicsFixedCosts context={context} month={month} costs={fixedCosts} onChanged={props.onFixedCostsChanged} />
          ) : null}
        </>
      ) : null}
      {place.tab === 'alerts' ? <HomeEconomicsAlerts month={month} analysis={alerts} costCoverageNotice={costCoverageNotice}
        onOpenAccounts={() => navigate({ tab: 'accounts', accountId: null })} /> : null}
    </>
  );
});

function EconomicsExport({ context, month }: Readonly<{ context: HomeAdministrationContext; month: HomeEconomicsMonth }>) {
  const inFlight = React.useRef<AbortController | null>(null);
  const [working, setWorking] = React.useState(false);
  React.useEffect(() => () => inFlight.current?.abort(), []);

  async function download() {
    if (inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    const isCurrent = () => !controller.signal.aborted && context.credentialLifetime?.isCurrent() !== false;
    const failed = () => { if (isCurrent()) Modal.alert(t('homeGovernance.economics.exportFailed'), t('homeGovernance.economics.exportFailedBody')); };
    setWorking(true);
    try {
      const read = await fetchHomeEconomicsCsv({
        scope: context.scope, period: { fromDay: month.fromDay, toDay: month.toDay }, signal: controller.signal,
      });
      if (!isCurrent()) return;
      if (read.kind !== 'ready') {
        failed();
        return;
      }
      const outcome = await deliverUsageTextDocument({
        content: read.period.csv, fileName: read.period.fileName, mimeType: 'text/csv;charset=utf-8', isCurrent,
      });
      if (outcome.kind === 'failed' || outcome.kind === 'unavailable') failed();
    } catch {
      failed();
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  return (
    <RoundButton size="small" display="secondary" leading={<Icon name="download" size={ICON_SIZE.xs} />} title={t('homeGovernance.economics.exportCsv')}
      testID="home-economics-export" loading={working} onPress={() => void download()} />
  );
}

function renderAccountPeriod(period: HomeEconomicsPeriodV1): React.ReactNode {
  const statement = buildHomeEconomicsStatement({
    revenue: period.revenue,
    costs: period.costs[0] ?? null,
    fixedCosts: [],
  });
  return (
    <>
      {statement.incomplete ? <AttentionBanner tone="neutral"
        title={t('homeGovernance.economics.incompleteTitle')}
        description={t('homeGovernance.economics.incompleteBody')} /> : null}
      <BreakdownGroup testID="home-economics-account-statement"
        title={t('homeGovernance.economics.accountGrossProfit')}
        lines={statement.lines.filter(line => line.id !== 'operating-profit')} />
      {statement.costLines.length > 0 ? <BreakdownGroup testID="home-economics-account-costs"
        title={t('homeGovernance.economics.costByFeature')} lines={statement.costLines} /> : null}
    </>
  );
}

/** The page's known slots, held while the month is read: the facts, the statement's lines and nothing more. */
function EconomicsPlaceholder(props: Readonly<{ month: HomeEconomicsMonth }>) {
  const facts = React.useMemo<FactStripFact[]>(() => {
    const lead = <SkeletonTitle lineHeight={Typography.variant('label').lineHeight} line="title" />;
    return [
      { key: 'net-revenue', label: t('homeGovernance.economics.netRevenue'), value: '\u00a0', lead },
      { key: 'gross-margin', label: t('homeGovernance.economics.grossMargin'), value: '\u00a0', lead },
      { key: 'operating-profit', label: t('homeGovernance.economics.operatingProfit'), value: '\u00a0', lead },
    ];
  }, []);
  const lines = React.useMemo(
    () => [
      {
        id: 'revenue',
        label: t('homeGovernance.economics.revenue'),
        weight: 'subtotal' as const,
      },
      {
        id: 'fees',
        label: t('homeGovernance.economics.paymentFees'),
        indent: true,
      },
      {
        id: 'cost-of-service',
        label: t('homeGovernance.economics.costOfService'),
        indent: true,
      },
      {
        id: 'gross-profit',
        label: t('homeGovernance.economics.grossProfit'),
        weight: 'subtotal' as const,
      },
      {
        id: 'operating-profit',
        label: t('homeGovernance.economics.operatingProfit'),
        weight: 'total' as const,
      },
    ],
    [],
  );
  return (
    <View
      testID="home-economics-loading"
      accessibilityLabel={t('homeGovernance.economics.title')}
    >
      <EconomicsFacts facts={facts} />
      <StatementGroup
        month={props.month}
        lines={lines.map((line) => ({ ...line, amount: null }))}
      />
    </View>
  );
}

function EconomicsStatement(
  props: Readonly<{
    month: HomeEconomicsMonth;
    statement: ReturnType<typeof buildHomeEconomicsStatement>;
    costCoverageNotice: React.ReactNode;
    onReviewPlans: () => void;
    onAddFixedCosts: () => void;
  }>,
) {
  const { month, statement } = props;
  if (statement.empty) {
    // Nothing yet (lab `aeEcon-E`): what the page will show and the two things that start it, in the section's sheet.
    return (
      <ItemGroup testID="home-economics-empty">
        <SurfaceStateCard kind="empty"
          iconName="chart-line"
          title={t('homeGovernance.economics.emptyTitle', {
            month: month.label,
          })}
          reason={t('homeGovernance.economics.emptyBody')}
          action={{ testID: 'home-economics-review-plans', label: t('homeGovernance.economics.reviewPlans'), onPress: props.onReviewPlans }}
          secondaryAction={{ testID: 'home-economics-add-fixed-costs', label: t('homeGovernance.economics.addFixedCosts'), onPress: props.onAddFixedCosts }}
        />
      </ItemGroup>
    );
  }
  return (
    <View testID="home-economics-statement">
      {props.costCoverageNotice}
      <EconomicsFacts facts={statement.facts} />
      <StatementGroup month={month} lines={statement.lines} />
    </View>
  );
}

/** Costs › Breakdown (lab `aeCosts-B`): what each metered feature cost to run, then the month's fixed costs. */
function EconomicsCostBreakdown(
  props: Readonly<{
    month: HomeEconomicsMonth;
    statement: ReturnType<typeof buildHomeEconomicsStatement>;
    onAddFixedCosts: () => void;
  }>,
) {
  const { month, statement } = props;
  if (statement.costLines.length === 0 && statement.fixedLines.length === 0) {
    return (
      <ItemGroup testID="home-economics-costs-empty">
        <SurfaceStateCard kind="empty"
          iconName="chart-bar"
          title={t('homeGovernance.economics.costsEmptyTitle', { month: month.label })}
          reason={t('homeGovernance.economics.costsEmptyBody')}
          action={{ testID: 'home-economics-costs-add-fixed', label: t('homeGovernance.economics.addFixedCosts'), onPress: props.onAddFixedCosts }}
        />
      </ItemGroup>
    );
  }
  return (
    <View testID="home-economics-breakdown">
      {statement.costLines.length ? (
        <BreakdownGroup
          testID="home-economics-costs"
          title={t('homeGovernance.economics.costByFeature')}
          description={t('homeGovernance.economics.costByFeatureBody')}
          aux={t('homeGovernance.economics.shareOfCost')}
          lines={statement.costLines}
        />
      ) : null}
      {statement.fixedLines.length ? (
        <BreakdownGroup
          testID="home-economics-fixed"
          title={t('homeGovernance.economics.fixedCosts')}
          description={t('homeGovernance.economics.fixedCostsBody')}
          lines={statement.fixedLines}
        />
      ) : null}
    </View>
  );
}

/** The month at a glance: net revenue, gross margin and operating profit, in the page's ruled fact cells. */
function EconomicsFacts(props: Readonly<{ facts: readonly FactStripFact[] }>) {
  const phone = useDeviceType() === 'phone';
  // Two to a phone row: the bottom line, operating profit, takes its own row rather than half of one.
  const facts = React.useMemo(
    () =>
      phone
        ? props.facts.map((fact, index) =>
            index === props.facts.length - 1 ? { ...fact, wide: true } : fact,
          )
        : props.facts,
    [phone, props.facts],
  );
  return (
    <ItemGroup testID="home-economics-facts">
      <FactStrip
        facts={facts}
        layout="columns"
        divided
        narrow={phone}
        reserveDetail
      />
    </ItemGroup>
  );
}

type ShownLine = Omit<HomeEconomicsLine, 'amount'> &
  Readonly<{ amount: string | null }>;

function StatementGroup(
  props: Readonly<{ month: HomeEconomicsMonth; lines: readonly ShownLine[] }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <ItemGroup
      testID="home-economics-statement-lines"
      title={t('homeGovernance.economics.statementTitle', {
        month: props.month.label,
      })}
      description={t(
        props.month.current
          ? 'homeGovernance.economics.statementSoFar'
          : 'homeGovernance.economics.statementClosed',
      )}
    >
      <AlignedStatementList
        theme={pluginTheme}
        aux={t('homeGovernance.economics.ofRevenue')}
        head={{
          label: props.month.label,
          amount: t('homeGovernance.economics.amount'),
        }}
      >
        {props.lines.map((line) => (
          <StatementLine key={line.id} line={line} />
        ))}
      </AlignedStatementList>
    </ItemGroup>
  );
}

function BreakdownGroup(
  props: Readonly<{
    testID: string;
    title: string;
    description?: string;
    aux?: string;
    lines: readonly HomeEconomicsLine[];
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <ItemGroup
      testID={props.testID}
      title={props.title}
      description={props.description}
    >
      <AlignedStatementList
        theme={pluginTheme}
        {...(props.aux ? { aux: props.aux } : {})}
      >
        {props.lines.map((line) => (
          <StatementLine key={line.id} line={line} />
        ))}
      </AlignedStatementList>
    </ItemGroup>
  );
}

const StatementLine = React.memo(function StatementLine(
  props: Readonly<{ line: ShownLine }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const { line } = props;
  return (
    <AlignedStatementRow
      theme={pluginTheme}
      testID={`home-economics-line:${line.id}`}
      label={line.label}
      amount={line.amount}
      {...(line.sub ? { sub: line.sub } : {})}
      {...(line.amountSub ? { amountSub: line.amountSub } : {})}
      {...(line.aux ? { aux: line.aux } : {})}
      {...(line.weight ? { weight: line.weight } : {})}
      {...(line.indent ? { indent: true } : {})}
      {...(line.tone ? { tone: line.tone } : {})}
      {...(line.estimated ? { estimated: true } : {})}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
  },
}));
