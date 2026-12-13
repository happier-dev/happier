import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierDataTable, HappierPressable, type HappierDataColumn } from '@happier-dev/plugin-ui/presentation';
import type { AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { hasCompleteCostMeasurement, type HomeEconomicsPeriodV1 } from '@happier-dev/protocol/home/economics';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useHomeBillingPlanFacts } from '@/components/settings/home/billing/useHomeBillingReads';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { fetchHomeEconomicsPeriod, type HomeEconomicsReadResult } from '@/sync/api/home/apiHomeEconomics';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { getCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { getPreferredLanguage, t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { HomeEconomicsAnalysisNotice } from './HomeEconomicsAnalysisViews';
import type { HomeEconomicsMonth } from './homeEconomicsStatement';
import type { HomeEconomicsAnalysisOf, HomeEconomicsAnalysisRead } from './useHomeEconomicsAnalysis';

type RankedAccount = HomeEconomicsAnalysisOf<'accounts'>['accounts'][number];
type AccountFilter = 'all' | 'paying' | 'free';
const NO_ACCOUNTS: readonly RankedAccount[] = Object.freeze([]);
/** The Highest cost table shows this many until "Show all"; the ranking itself is the Home's, complete. */
const HIGHEST_COST_SHOWN = 6;
const AVATAR_PX = 24;
const DASH = '—';

type AccountName = Readonly<{ name: string; monogram: string | null; avatarUrl: string | null }>;

/** An Account's name as the console says it, from that Account's display profile. */
export function useHomeEconomicsAccountName(context: HomeAdministrationContext, accountId: string | null): AccountName | null {
    const ids = React.useMemo(() => accountId ? [accountId] : [], [accountId]);
    const { byAccountId } = useHomeBillingPlanFacts(context.scope, ids, context.projection.capabilities.manageHomeSettings);
    return accountId ? accountName(context.scope.accountId, accountId, byAccountId.get(accountId)?.profile) : null;
}

function accountName(viewerAccountId: string, accountId: string, profile: AccountDisplayProfileV1 | undefined): AccountName {
    const name = resolveAccountDisplayName({ accountId, profile, viewerAccountId });
    return { name: name.name, monogram: name.named ? name.name : null, avatarUrl: profile?.avatarUrl ?? null };
}

/**
 * Economics › Accounts (lab `aeEcon-A`): the month's comparable Accounts ranked by signed loss, from the Home's complete
 * period ranking (unopened Accounts included). Two tables: the Accounts that cost more than they brought in, and the
 * ones that cost the most to run. A row opens the Account's month.
 */
export function HomeEconomicsAccounts(props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    analysis: HomeEconomicsAnalysisRead<'accounts'>;
    onOpenAccount: (accountId: string) => void;
}>) {
    const { analysis, context, month, onOpenAccount } = props;
    const phone = useDeviceType() === 'phone';
    const locale = getPreferredLanguage();
    const [filter, setFilter] = React.useState<AccountFilter>('all');
    const [showAll, setShowAll] = React.useState(false);
    const ranked = analysis.read?.kind === 'ready' ? analysis.read.period.accounts : NO_ACCOUNTS;
    const shown = React.useMemo(() => ranked.filter((row) => filter === 'all'
        || (filter === 'paying' ? row.netRevenueCents > 0 : row.netRevenueCents <= 0)), [filter, ranked]);
    const aboveRevenue = React.useMemo(() => shown.filter((row) => row.lossCents > 0), [shown]);
    const highestCost = React.useMemo(() => [...shown].sort((a, b) => b.costCents - a.costCents), [shown]);
    const displayedHighestCost = React.useMemo(() => showAll ? highestCost : highestCost.slice(0, HIGHEST_COST_SHOWN), [highestCost, showAll]);
    const displayedIds = React.useMemo(() => Array.from(new Set([
        ...aboveRevenue.map(row => row.accountId),
        ...displayedHighestCost.map(row => row.accountId),
    ])), [aboveRevenue, displayedHighestCost]);
    const { byAccountId } = useHomeBillingPlanFacts(context.scope, displayedIds, context.projection.capabilities.manageHomeSettings);
    const viewerAccountId = context.scope.accountId;
    const names = React.useCallback((id: string) => accountName(viewerAccountId, id, byAccountId.get(id)?.profile),
        [byAccountId, viewerAccountId]);
    const facts = React.useMemo<FactStripFact[]>(() => {
        const paying = ranked.filter((row) => row.netRevenueCents > 0);
        const above = ranked.filter((row) => row.lossCents > 0);
        const payingCost = paying.reduce((sum, row) => sum + row.costCents, 0);
        const payingNet = paying.reduce((sum, row) => sum + row.netRevenueCents, 0);
        return [
            {
                key: 'above-revenue', label: t('homeGovernance.economics.costAboveRevenue'),
                value: getCachedNumberFormatter(locale).format(above.length),
                detail: t('homeGovernance.economics.costAboveRevenueDetail', { paying: above.filter((row) => row.netRevenueCents > 0).length }),
            },
            {
                key: 'cost-per-paying', label: t('homeGovernance.economics.costPerPaying'),
                value: paying.length ? formatMinorAmount(Math.round(payingCost / paying.length), 'usd', locale, { exact: true }) : DASH,
                detail: paying.length
                    ? t('homeGovernance.economics.netPerPaying', { amount: formatMinorAmount(Math.round(payingNet / paying.length), 'usd', locale, { exact: true }) })
                    : t('homeGovernance.economics.noPayingAccounts'),
            },
            {
                key: 'ranked', label: t('homeGovernance.economics.accountsCounted'),
                value: getCachedNumberFormatter(locale).format(ranked.length),
                detail: analysis.read?.kind === 'ready' && analysis.read.period.incomparableAccounts > 0
                    ? t('homeGovernance.economics.accountsIncomparable', { count: analysis.read.period.incomparableAccounts })
                    : t('homeGovernance.economics.accountsCountedDetail'),
            },
        ];
    }, [analysis.read, locale, ranked]);

    if (analysis.read?.kind !== 'ready') {
        return (
            <ItemGroup testID="home-economics-accounts" title={t('homeGovernance.economics.accountsTab')}>
                <HomeEconomicsAnalysisNotice read={analysis.read} loading={analysis.loading} retry={analysis.retry} month={month} testID="home-economics-accounts" />
            </ItemGroup>
        );
    }
    if (ranked.length === 0) {
        return (
            <ItemGroup testID="home-economics-accounts">
                <SurfaceStateCard kind="empty" iconName="users" testID="home-economics-accounts-empty"
                    title={t('homeGovernance.economics.accountsEmptyTitle', { month: month.label })}
                    reason={t('homeGovernance.economics.accountsEmptyBody')} />
            </ItemGroup>
        );
    }
    return (
        <View testID="home-economics-accounts">
            <ItemGroup surface="none">
                <SegmentedTabBar<AccountFilter>
                    testIDPrefix="home-economics-accounts-filter"
                    presentation="pills"
                    tabs={[
                        { id: 'all', label: t('homeGovernance.economics.filterAll') },
                        { id: 'paying', label: t('homeGovernance.economics.filterPaying') },
                        { id: 'free', label: t('homeGovernance.economics.filterFree') },
                    ]}
                    activeTabId={filter}
                    onSelectTab={setFilter}
                />
            </ItemGroup>
            <ItemGroup testID="home-economics-accounts-facts">
                <FactStrip facts={facts} layout="columns" divided narrow={phone} />
            </ItemGroup>
            <ItemGroup testID="home-economics-above-revenue"
                title={t('homeGovernance.economics.costAboveRevenue')}
                description={t('homeGovernance.economics.costAboveRevenueBody', { month: month.label })}>
                {aboveRevenue.length === 0 ? (
                    <SurfaceStateCard testID="home-economics-above-revenue-none" kind="success" size="line"
                        title={t('homeGovernance.economics.costAboveRevenueNone')} />
                ) : (
                    <AccountTable testID="home-economics-above-revenue-table" rows={aboveRevenue} names={names}
                        label={t('homeGovernance.economics.costAboveRevenue')} onOpen={onOpenAccount} />
                )}
            </ItemGroup>
            <ItemGroup testID="home-economics-highest-cost"
                title={t('homeGovernance.economics.highestCostTitle')}
                description={t('homeGovernance.economics.highestCostBody', { month: month.label })}
                actionLayout="trailing"
                action={highestCost.length > HIGHEST_COST_SHOWN ? (
                    <RoundButton testID="home-economics-highest-cost-all" size="small" display="inverted"
                        title={showAll ? t('homeGovernance.economics.showFewer') : t('homeGovernance.economics.showAll', { count: highestCost.length })}
                        onPress={() => setShowAll((value) => !value)} />
                ) : undefined}>
                {highestCost.length === 0 ? (
                    <SurfaceStateCard kind="empty" size="line" title={t('homeGovernance.economics.filterNone')} />
                ) : (
                    <AccountTable testID="home-economics-highest-cost-table" names={names}
                        rows={displayedHighestCost}
                        label={t('homeGovernance.economics.highestCostTitle')} onOpen={onOpenAccount} />
                )}
            </ItemGroup>
        </View>
    );
}

/** One ranked table: the Account, then what it brought in, cost and kept, and the margin as a share of revenue. */
function AccountTable(props: Readonly<{
    testID: string;
    label: string;
    rows: readonly RankedAccount[];
    names: (accountId: string) => AccountName;
    onOpen: (accountId: string) => void;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const locale = getPreferredLanguage();
    const columns = React.useMemo<HappierDataColumn[]>(() => [
        { label: t('homeGovernance.economics.colAccount') },
        { label: t('homeGovernance.economics.colRevenue'), priority: 'secondary' },
        { label: t('homeGovernance.economics.colCost'), priority: 'primary' },
        { label: t('homeGovernance.economics.colMargin'), priority: 'primary' },
        { label: t('homeGovernance.economics.colShare'), priority: 'secondary' },
    ], []);
    const model = React.useMemo(() => {
        const money = (cents: number) => formatMinorAmount(cents, 'usd', locale, { exact: true });
        const people = props.rows.map((row) => props.names(row.accountId));
        return {
            people,
            ids: props.rows.map((row) => row.accountId),
            leads: props.rows.map((row, index) => (
                <Avatar id={row.accountId} size={AVATAR_PX} imageUrl={people[index]!.avatarUrl} monogram={people[index]!.monogram} />
            )),
            cells: props.rows.map((row, index) => {
                const margin = row.netRevenueCents - row.costCents;
                // A cost with features the Home has not measured, or a fee it estimated, reads as the statement marks it.
                const costAbout = hasCompleteCostMeasurement(row.measuredMask) ? '' : '≈';
                const marginAbout = costAbout || (row.feeEstimated ? '≈' : '');
                return [
                    people[index]!.name,
                    row.netRevenueCents > 0 ? money(row.netRevenueCents) : DASH,
                    `${costAbout}${money(row.costCents)}`,
                    `${marginAbout}${margin < 0 ? `−${money(-margin)}` : money(margin)}`,
                    row.netRevenueCents > 0 ? `${Math.round((margin / row.netRevenueCents) * 100)}%` : DASH,
                ];
            }),
        };
    }, [locale, props.names, props.rows]);
    return (
        <View testID={props.testID}>
            <HappierDataTable
                theme={pluginTheme}
                label={props.label}
                columns={columns}
                rows={model.cells}
                rowIds={model.ids}
                rowLeads={model.leads}
                renderRow={(_row, visual, index) => (
                    <HappierPressable
                        testID={`home-economics-account:${model.ids[index]}`}
                        accessibilityRole="button"
                        accessibilityLabel={model.people[index]!.name}
                        onPress={() => props.onOpen(model.ids[index]!)}
                    >
                        {visual}
                    </HappierPressable>
                )}
            />
        </View>
    );
}

/**
 * One Account's month (lab `aeEcon-D`), under the identity header the page draws for it: what it brought in and cost,
 * from the Home's period read scoped to that Account.
 */
export function HomeEconomicsAccountPeriod(props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    accountId: string;
    renderPeriod: (period: HomeEconomicsPeriodV1) => React.ReactNode;
}>) {
    const { context, accountId, month, renderPeriod } = props;
    const { scope } = context;
    const { fromDay, toDay } = month;
    const [read, setRead] = React.useState<HomeEconomicsReadResult<HomeEconomicsPeriodV1> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        const controller = new AbortController();
        void fetchHomeEconomicsPeriod({ scope, period: { accountId, fromDay, toDay }, signal: controller.signal })
            .catch(() => ({ kind: 'failed' as const }))
            .then(result => { if (!controller.signal.aborted) setRead(result); });
        return () => controller.abort();
    }, [scope, accountId, fromDay, toDay, attempt]);
    if (read?.kind === 'ready') return <>{renderPeriod(read.period)}</>;
    return (
        <ItemGroup testID="home-economics-account-period">
            {read === null ? <ItemLoadStateRows state={{ kind: 'loading' }} rows={3} /> : (
                <SurfaceStateCard kind={read.kind === 'forbidden' ? 'denied' : 'error'} size="line"
                    title={t(read.kind === 'forbidden' ? 'homeGovernance.forbiddenTitle' : 'homeGovernance.economics.loadAccountFailed')}
                    action={read.kind === 'failed' ? { label: t('homeGovernance.retry'), onPress: () => {
                        setRead(null);
                        setAttempt(previous => previous + 1);
                    } } : undefined} />
            )}
        </ItemGroup>
    );
}
