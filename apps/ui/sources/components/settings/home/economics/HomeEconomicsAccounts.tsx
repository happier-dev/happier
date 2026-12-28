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
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { fetchHomeEconomicsPeriod } from '@/sync/api/home/apiHomeEconomics';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { getAppFormattingLocale, getCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { t, usePreferredLanguage } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { useHomeEconomicsRead, type HomeEconomicsPeriodRequest } from './useHomeEconomicsRead';
import { HomeEconomicsReadNotice } from './HomeEconomicsReadNotice';
import { hasReportableServiceCost, type HomeEconomicsMonth } from './homeEconomicsStatement';
import type { HomeEconomicsAnalysisOf, HomeEconomicsAnalysisRead } from './useHomeEconomicsAnalysis';

type RankedAccount = HomeEconomicsAnalysisOf<'accounts'>['accounts'][number];
type AccountFilter = 'all' | 'paying' | 'free';
const NO_ACCOUNTS: readonly RankedAccount[] = Object.freeze([]);
/** The Highest cost table shows this many until "Show all"; the ranking itself is the Home's, complete. */
const HIGHEST_COST_SHOWN = 6;
const AVATAR_PX = 24;
const DASH = '—';

type AccountName = Readonly<{ name: string; avatarUrl: string | null }>;

/** An Account's name as the console says it, from that Account's display profile. */
export function useHomeEconomicsAccountName(context: HomeAdministrationContext, accountId: string | null): AccountName | null {
    const ids = React.useMemo(() => accountId ? [accountId] : [], [accountId]);
    const { byAccountId } = useHomeBillingPlanFacts(context.scope, ids, context.projection.capabilities.manageHomeSettings);
    return accountId ? accountName(context.scope.accountId, accountId, byAccountId.get(accountId)?.profile) : null;
}

function accountName(viewerAccountId: string, accountId: string, profile: AccountDisplayProfileV1 | undefined): AccountName {
    return { name: resolveAccountDisplayName({ accountId, profile, viewerAccountId }).name, avatarUrl: profile?.avatarUrl ?? null };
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
    usePreferredLanguage();
    const locale = getAppFormattingLocale();
    const [filter, setFilter] = React.useState<AccountFilter>('all');
    const [showAll, setShowAll] = React.useState(false);
    const ranked = analysis.read?.kind === 'ready' ? analysis.read.period.accounts : NO_ACCOUNTS;
    const shown = React.useMemo(() => ranked.filter((row) => filter === 'all'
        || row.paying === (filter === 'paying')), [filter, ranked]);
    const aboveRevenue = React.useMemo(() => shown.filter((row) => row.lossCents > 0), [shown]);
    const highestCost = React.useMemo(() => [...shown].sort((a, b) => b.costCents - a.costCents), [shown]);
    const displayedHighestCost = React.useMemo(() => showAll ? highestCost : highestCost.slice(0, HIGHEST_COST_SHOWN), [highestCost, showAll]);
    const viewerAccountId = context.scope.accountId;
    const facts = React.useMemo<FactStripFact[]>(() => {
        const payerStatusKnown = ranked.every(row => row.paying !== undefined);
        const paying = ranked.filter((row) => row.paying === true);
        const above = ranked.filter((row) => row.lossCents > 0);
        const payingCost = paying.reduce((sum, row) => sum + row.costCents, 0);
        const payingNet = paying.reduce((sum, row) => sum + row.netRevenueCents, 0);
        const comparison = analysis.read?.kind === 'ready' ? analysis.read.period : null;
        const missing = comparison?.incomparable?.filter(row => row.reason === 'missing_costs').length ?? 0;
        const otherCurrency = (comparison?.incomparableAccounts ?? 0) - missing;
        const incomparableDetail = [
            ...(missing > 0 ? [t('homeGovernance.economics.alertPartialCosts', { count: missing })] : []),
            ...(otherCurrency > 0 ? [t('homeGovernance.economics.accountsIncomparable', { count: otherCurrency })] : []),
        ].join(' · ');
        return [
            {
                key: 'above-revenue', label: t('homeGovernance.economics.costAboveRevenue'),
                value: getCachedNumberFormatter(locale).format(above.length),
                detail: payerStatusKnown
                    ? t('homeGovernance.economics.costAboveRevenueDetail', { paying: above.filter((row) => row.paying === true).length })
                    : undefined,
            },
            {
                key: 'cost-per-paying', label: t('homeGovernance.economics.costPerPaying'),
                value: payerStatusKnown && paying.length ? formatMinorAmount(Math.round(payingCost / paying.length), 'usd', locale, { exact: true }) : DASH,
                detail: !payerStatusKnown ? undefined : paying.length
                    ? t('homeGovernance.economics.netPerPaying', { amount: formatMinorAmount(Math.round(payingNet / paying.length), 'usd', locale, { exact: true }) })
                    : t('homeGovernance.economics.noPayingAccounts'),
            },
            {
                key: 'ranked', label: t('homeGovernance.economics.accountsCounted'),
                value: getCachedNumberFormatter(locale).format(ranked.length),
                detail: incomparableDetail || t('homeGovernance.economics.accountsCountedDetail'),
            },
        ];
    }, [analysis.read, locale, ranked]);

    const notice = <HomeEconomicsReadNotice {...analysis} month={month} testID="home-economics-accounts" />;
    if (analysis.read?.kind !== 'ready') {
        return (
            <ItemGroup testID="home-economics-accounts" title={t('homeGovernance.economics.accountsTab')}>
                {notice}
            </ItemGroup>
        );
    }
    const incomparable = analysis.read.period.incomparable ?? [];
    if (ranked.length === 0 && incomparable.length === 0) {
        return (
            <ItemGroup testID="home-economics-accounts">
                {notice}
                <SurfaceStateCard kind="empty" iconName="users" testID="home-economics-accounts-empty"
                    title={t('homeGovernance.economics.accountsEmptyTitle', { month: month.label })}
                    reason={t('homeGovernance.economics.accountsEmptyBody')} />
            </ItemGroup>
        );
    }
    return (
        <View testID="home-economics-accounts">
            {notice}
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
                    <AccountTable testID="home-economics-above-revenue-table" rows={aboveRevenue} viewerAccountId={viewerAccountId}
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
                    <AccountTable testID="home-economics-highest-cost-table" viewerAccountId={viewerAccountId}
                        rows={displayedHighestCost}
                        label={t('homeGovernance.economics.highestCostTitle')} onOpen={onOpenAccount} />
                )}
            </ItemGroup>
            {incomparable.length > 0 ? (
                <ItemGroup testID="home-economics-incomparable-accounts">
                    {incomparable.filter(row => filter === 'all' || row.paying === (filter === 'paying')).map(row => {
                        const person = accountName(viewerAccountId, row.accountId, row.profile);
                        return (
                            <Item key={row.accountId}
                                testID={`home-economics-account:${row.accountId}`}
                                title={person.name}
                                subtitle={t(row.reason === 'missing_costs'
                                    ? 'homeGovernance.economics.incompleteTitle'
                                    : 'homeGovernance.economics.alertIncomparableBody')}
                                icon={<Avatar id={row.accountId} size={AVATAR_PX} imageUrl={person.avatarUrl} />}
                                showChevron
                                onPress={() => onOpenAccount(row.accountId)} />
                        );
                    })}
                </ItemGroup>
            ) : null}
        </View>
    );
}

/** One ranked table: the Account, then what it brought in, cost and kept, and the margin as a share of revenue. */
function AccountTable(props: Readonly<{
    testID: string;
    label: string;
    rows: readonly RankedAccount[];
    viewerAccountId: string;
    onOpen: (accountId: string) => void;
}>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    usePreferredLanguage();
    const locale = getAppFormattingLocale();
    const columns = React.useMemo<HappierDataColumn[]>(() => [
        { label: t('homeGovernance.economics.colAccount') },
        { label: t('homeGovernance.economics.colRevenue'), priority: 'secondary' },
        { label: t('homeGovernance.economics.colCost'), priority: 'primary' },
        { label: t('homeGovernance.economics.colMargin'), priority: 'primary' },
        { label: t('homeGovernance.economics.colShare'), priority: 'secondary' },
    ], []);
    const model = React.useMemo(() => {
        const money = (cents: number) => formatMinorAmount(cents, 'usd', locale, { exact: true });
        const people = props.rows.map((row) => accountName(props.viewerAccountId, row.accountId, row.profile));
        return {
            people,
            ids: props.rows.map((row) => row.accountId),
            leads: props.rows.map((row, index) => (
                <Avatar id={row.accountId} size={AVATAR_PX} imageUrl={people[index]!.avatarUrl} />
            )),
            cells: props.rows.map((row, index) => {
                const margin = row.netRevenueCents - row.costCents;
                // A cost with features the Home has not measured, or a fee it estimated, reads as the statement marks it.
                const incomplete = !hasCompleteCostMeasurement(row.measuredMask);
                const reportable = hasReportableServiceCost(row.costCents, incomplete);
                const costAbout = incomplete ? '≈' : '';
                const marginAbout = costAbout || (row.feeEstimated ? '≈' : '');
                return [
                    people[index]!.name,
                    row.netRevenueCents !== 0 ? money(row.netRevenueCents) : DASH,
                    reportable ? `${costAbout}${money(row.costCents)}` : DASH,
                    reportable ? `${marginAbout}${margin < 0 ? `−${money(-margin)}` : money(margin)}` : DASH,
                    reportable && row.netRevenueCents > 0
                        ? `${marginAbout}${Math.round((margin / row.netRevenueCents) * 100)}%`
                        : DASH,
                ];
            }),
        };
    }, [locale, props.rows, props.viewerAccountId]);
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
    refreshCalendar: () => void;
    presented: boolean;
}>) {
    const { context, accountId, month, renderPeriod } = props;
    const { scope } = context;
    const request = React.useCallback((params: HomeEconomicsPeriodRequest) =>
        fetchHomeEconomicsPeriod({ ...params, period: { ...params.period, accountId } }), [accountId]);
    const period = useHomeEconomicsRead(scope, month, props.presented, request, {
        subject: accountId, refreshCalendar: props.refreshCalendar,
    });
    if (period.read?.kind === 'ready') {
        return <>
            {period.refreshFailed ? <HomeEconomicsReadNotice {...period} month={month}
                testID="home-economics-account-period" /> : null}
            {renderPeriod(period.read.period)}
        </>;
    }
    return (
        <ItemGroup testID="home-economics-account-period">
            {period.read === null ? <ItemLoadStateRows state={{ kind: 'loading' }} rows={3} /> : (
                <HomeEconomicsReadNotice {...period} month={month} testID="home-economics-account-period" />
            )}
        </ItemGroup>
    );
}
