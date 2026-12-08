import * as React from 'react';
import { useRouter } from 'expo-router';
import type { HomeEconomicsPeriodV1 } from '@happier-dev/protocol/home/economics';
import type { HomeAccountRowV1 } from '@happier-dev/protocol/home/governance';

import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeAdministrationAccountPath } from '@/components/settings/home/governance/homeAdministrationRoutes';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useHomeAccountRoster } from '@/hooks/home/useHomeAccountRoster';
import { fetchHomeEconomicsPeriod, type HomeEconomicsReadResult } from '@/sync/api/home/apiHomeEconomics';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';

import type { HomeEconomicsMonth } from './homeEconomicsStatement';

function accountTitle(context: HomeAdministrationContext, row: HomeAccountRowV1) {
    return resolveAccountDisplayName({
        accountId: row.accountId,
        profile: row.profile,
        signInEmail: row.authentication.signInEmail,
        viewerAccountId: context.scope.accountId,
    });
}

export function HomeEconomicsAccounts(props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    renderPeriod: (period: HomeEconomicsPeriodV1) => React.ReactNode;
}>) {
    const { context } = props;
    const roster = useHomeAccountRoster(context.scope, true);
    const [accountId, setAccountId] = React.useState<string | null>(null);
    const selected = roster.rows.find(row => row.accountId === accountId);
    if (selected) {
        return <AccountPeriod key={`${selected.accountId}:${props.month.key}`}
            {...props} account={selected} onBack={() => setAccountId(null)} />;
    }
    return (
        <ItemGroup title={t('homeGovernance.economics.accountsTab')}>
                {roster.rows.map(row => {
                    const title = accountTitle(context, row);
                    return <Item key={row.accountId} title={title.name} subtitle={title.hint ?? undefined}
                        testID={`home-economics-account:${row.accountId}`}
                        onPress={() => setAccountId(row.accountId)} />;
                })}
                {roster.status === 'loading' && roster.rows.length === 0 ? <ItemLoadStateRows state={{ kind: 'loading' }} /> : null}
                {roster.error ? <SurfaceStateCard kind="error" size="line" title={t('homeGovernance.economics.loadAccountsFailed')}
                    action={{ label: t('homeGovernance.retry'), onPress: roster.reload }} /> : null}
                {roster.status === 'ready' && roster.rows.length === 0 ? <Item title={t('homeGovernance.economics.noAccounts')} /> : null}
                {roster.rows.length > 0 && roster.hasMore && !roster.error ? <Item
                    title={t('homeGovernance.economics.moreAccounts')}
                    disabled={roster.status === 'loading_more'} onPress={roster.loadMore} /> : null}
        </ItemGroup>
    );
}

function AccountPeriod(props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    account: HomeAccountRowV1;
    onBack: () => void;
    renderPeriod: (period: HomeEconomicsPeriodV1) => React.ReactNode;
}>) {
    const router = useRouter();
    const { context, account, month, renderPeriod } = props;
    const { scope } = context;
    const { fromDay, toDay } = month;
    const { accountId } = account;
    const [read, setRead] = React.useState<HomeEconomicsReadResult<HomeEconomicsPeriodV1> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        const controller = new AbortController();
        void fetchHomeEconomicsPeriod({ scope, period: { accountId, fromDay, toDay }, signal: controller.signal })
            .catch(() => ({ kind: 'failed' as const }))
            .then(result => { if (!controller.signal.aborted) setRead(result); });
        return () => controller.abort();
    }, [scope, accountId, fromDay, toDay, attempt]);
    return (
        <>
            <ItemGroup title={accountTitle(context, account).name}>
                <Item title={t('homeGovernance.economics.backToAccounts')} onPress={props.onBack} />
                <Item title={t('homeGovernance.economics.openInPeople')} testID="home-economics-open-person"
                    onPress={() => router.push(homeAdministrationAccountPath(scope.serverId, accountId))} />
                {read === null ? <ItemLoadStateRows state={{ kind: 'loading' }} /> : null}
                {read && read.kind !== 'ready' ? <SurfaceStateCard kind={read.kind === 'forbidden' ? 'denied' : 'error'}
                    size="line" title={t(read.kind === 'forbidden' ? 'homeGovernance.forbiddenTitle' : 'homeGovernance.economics.loadAccountFailed')}
                    action={read.kind === 'failed' ? { label: t('homeGovernance.retry'), onPress: () => {
                        setRead(null);
                        setAttempt(previous => previous + 1);
                    } } : undefined} /> : null}
            </ItemGroup>
            {read?.kind === 'ready' ? renderPeriod(read.period) : null}
        </>
    );
}
