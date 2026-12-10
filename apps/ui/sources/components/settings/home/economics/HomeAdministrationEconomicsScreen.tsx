import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { HomeEconomicsPeriodV1 } from '@happier-dev/protocol/home/economics';
import {
  AlignedStatementList,
  AlignedStatementRow,
} from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { HomeAdministrationSection } from '@/components/settings/home/governance/HomeAdministrationSection';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { deliverUsageTextDocument } from '@/components/settings/usage/usageExportFile';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import type { SelectionListFilter } from '@/components/ui/selectionList/_types';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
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
import { HomeEconomicsAccounts } from './HomeEconomicsAccounts';
import { HomeEconomicsFixedCosts } from './HomeEconomicsFixedCosts';
import { HomeEconomicsRates } from './HomeEconomicsRates';

type EconomicsTab = 'overview' | 'accounts' | 'fixed' | 'rates';

type PeriodState = Readonly<{
  status: 'loading' | 'settled';
  read: HomeEconomicsOverviewRead | null;
}>;
const LOADING: PeriodState = { status: 'loading', read: null };

/**
 * One month's read, when the page opens or the month changes; nothing polls. A month read before keeps its answer
 * while it is read again (Retry), so the figures never flash away.
 */
function useHomeEconomicsOverview(
  scope: ServerAccountScope,
  month: HomeEconomicsMonth,
  enabled: boolean,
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
  }, [enabled, scope, fromDay, toDay, key, attempt]);
  const retry = React.useCallback(() => setAttempt((value) => value + 1), []);
  return { state: byMonth.get(key) ?? LOADING, retry };
}

/**
 * Economics (owner console, lab cloud-admin-1205 `aeEcon`): what a Happier Cloud Home earned in a month, what it
 * cost to run and what is left. Owners only, and only on a Home that sells plans; every figure comes from the
 * Home's period source and nothing is estimated here.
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
    const [tab, setTab] = React.useState<EconomicsTab>('overview');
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
    return (
      <HomeAdministrationSection
        serverId={props.serverId}
        title={t('homeGovernance.economics.title')}
        description={t('homeGovernance.pages.economics')}
        pageActions={(context) =>
          context.projection.capabilities.manageHomeSettings && tab !== 'rates'
            ? {
                // The month is what the whole page reads; a phone keeps it under the title, not in the bar's overflow.
                actionsPlacement: 'page',
                actions: (
                  <SelectionListFilterChip
                    filter={monthFilter}
                    currentUiContextCommandScope={monthFilter.testID}
                  />
                ),
              }
            : {}
        }
        renderLoading={() => <EconomicsPlaceholder month={month} />}
      >
        {(context) => <EconomicsBody context={context} month={month} tab={tab} onSelectTab={setTab} />}
      </HomeAdministrationSection>
    );
  },
);

const EconomicsBody = React.memo(function EconomicsBody(
  props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    tab: EconomicsTab;
    onSelectTab: (tab: EconomicsTab) => void;
  }>,
) {
  const { context, month, tab, onSelectTab } = props;
  const isOwner = context.projection.capabilities.manageHomeSettings;
  const { state, retry } = useHomeEconomicsOverview(
    context.scope,
    month,
    isOwner,
  );
  const read = state.read;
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
  return (
    <>
      <ItemGroup surface="none">
        <SegmentedTabBar
          testIDPrefix="home-economics-tab"
          tabs={[
            { id: 'overview', label: t('homeGovernance.economics.overviewTab') },
            { id: 'accounts', label: t('homeGovernance.economics.accountsTab') },
            { id: 'fixed', label: t('homeGovernance.economics.fixedCosts') },
            { id: 'rates', label: t('homeGovernance.economics.ratesTab') },
          ]}
          activeTabId={tab}
          onSelectTab={onSelectTab}
        />
        {tab !== 'rates' ? <EconomicsExport key={month.key} context={context} month={month} /> : null}
      </ItemGroup>
      {tab === 'overview' ? <EconomicsStatement month={month} statement={buildHomeEconomicsStatement(read.period)} /> : null}
      {tab === 'accounts' ? <HomeEconomicsAccounts context={context} month={month} renderPeriod={renderAccountPeriod} /> : null}
      {tab === 'fixed' ? <HomeEconomicsFixedCosts context={context} month={month} onChanged={retry} /> : null}
      {tab === 'rates' ? <HomeEconomicsRates context={context} /> : null}
    </>
  );
});

function EconomicsExport({ context, month }: Readonly<{ context: HomeAdministrationContext; month: HomeEconomicsMonth }>) {
  const inFlight = React.useRef<AbortController | null>(null);
  const [state, setState] = React.useState<'idle' | 'working' | 'failed'>('idle');
  React.useEffect(() => () => inFlight.current?.abort(), []);

  async function download() {
    if (inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    const isCurrent = () => !controller.signal.aborted && context.credentialLifetime?.isCurrent() !== false;
    setState('working');
    try {
      const read = await fetchHomeEconomicsCsv({
        scope: context.scope, period: { fromDay: month.fromDay, toDay: month.toDay }, signal: controller.signal,
      });
      if (!isCurrent()) return;
      if (read.kind !== 'ready') {
        setState('failed');
        return;
      }
      const outcome = await deliverUsageTextDocument({
        content: read.period.csv, fileName: read.period.fileName, mimeType: 'text/csv;charset=utf-8', isCurrent,
      });
      if (isCurrent()) setState(outcome.kind === 'failed' || outcome.kind === 'unavailable' ? 'failed' : 'idle');
    } catch {
      if (isCurrent()) setState('failed');
    } finally {
      inFlight.current = null;
    }
  }

  return (
    <SectionButtonRow footnote={state === 'failed' ? t('homeGovernance.economics.exportFailed') : null}
      footnoteTone="danger" footnoteTestID="home-economics-export-failed">
      <RoundButton size="small" title={t('homeGovernance.economics.exportCsv')}
        testID="home-economics-export" loading={state === 'working'} onPress={() => void download()} />
    </SectionButtonRow>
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
  }>,
) {
  const { month, statement } = props;
  if (statement.empty) {
    return (
      <ItemGroup testID="home-economics-empty">
        <EmptyState
          layout="inline"
          iconName="chart-line"
          title={t('homeGovernance.economics.emptyTitle', {
            month: month.label,
          })}
          subtitle={t('homeGovernance.economics.emptyBody')}
        />
      </ItemGroup>
    );
  }
  return (
    <View testID="home-economics-statement">
      {statement.incomplete ? (
        <AttentionBanner
          testID="home-economics-incomplete"
          tone="neutral"
          title={t('homeGovernance.economics.incompleteTitle')}
          description={t(
            month.current
              ? 'homeGovernance.economics.incompleteBodyCurrent'
              : 'homeGovernance.economics.incompleteBody',
          )}
        />
      ) : null}
      <EconomicsFacts facts={statement.facts} />
      <StatementGroup month={month} lines={statement.lines} />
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
