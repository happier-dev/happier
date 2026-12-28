import * as React from 'react';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { isActiveHomeAccountStatus, type HomeAdministrationEventV1 } from '@happier-dev/protocol/home/governance';
import { useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { useHomeAuditList } from '@/hooks/home/useHomePagedList';
import { t } from '@/text';
import { readCurrentManagedMachineInventoryMachines } from '@/components/settings/machines/managed/managedMachineInventorySnapshotReader';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { readSavedSecretCatalogName } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { readManagedLaunchName } from '@/utils/sessions/machineDisplayNames';

import { HomeAdministrationSection } from './HomeAdministrationSection';
import { HomePagedReadFailure } from './HomePagedReadFailure';
import type { HomeAdministrationContext } from './homeAdministrationContext';
import { presentHomeAuditEvent, type HomeAuditNames } from './homeAuditPresentation';

/** One administration event: who, what, the changed values, and when. Shared with the person page. */
export const HomeActivityRow = React.memo(function HomeActivityRow(props: Readonly<{
    event: HomeAdministrationEventV1;
    now: number;
    scope: ServerAccountScope;
    methodName?: HomeAuditNames['methodName'];
}>) {
    const { theme } = useUnistyles();
    const { event, scope } = props;
    const row = presentHomeAuditEvent(event, scope.accountId, {
        methodName: props.methodName ?? (id => id),
        machineName: (id) => {
            const homeId = getServerProfileById(scope.serverId)?.serverIdentityId;
            if (!homeId) return undefined;
            const machines = readCurrentManagedMachineInventoryMachines(scope, homeId);
            return readManagedLaunchName(machines?.find(machine => machine.id === id));
        },
        secretName: (id) => {
            if (event.target?.kind !== 'account' || event.target.id !== scope.accountId) return undefined;
            let ref: string;
            try {
                ref = formatSharedSavedSecretRefV1(id);
            } catch {
                return undefined;
            }
            return readSavedSecretCatalogName(scope, ref).name ?? undefined;
        },
    });
    const lines = [
        ...(row.area ? [row.area] : []),
        ...(row.subject ? [row.subject] : []),
        ...row.changes.map((change) => `${change.label ? `${change.label}  ` : ''}${change.from} → ${change.to}`),
    ];
    return (
        <Item
            testID={`home-activity-row:${props.event.id}`}
            leftElement={row.actorAccount
                ? <Avatar id={row.actorAccount.id} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={row.actorAccount.avatarUrl} />
                : <Icon name="terminal" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
            title={`${row.actor} ${row.verb}`}
            titleLines={0}
            subtitle={lines.join('\n')}
            subtitleLines={0}
            detail={formatRelativeTimeShort(props.event.at, props.now)}
            mode="info"
            showChevron={false}
        />
    );
});

const ActivityList = React.memo(function ActivityList(props: Readonly<{
    context: HomeAdministrationContext;
    targetId?: string;
}>) {
    const { context, targetId } = props;
    const canView = isActiveHomeAccountStatus(context.projection.viewer.status);
    // Opened from a person's page, the list is about that person only (`home.audit.list{targetId}`).
    const audit = useHomeAuditList({
        scope: context.scope,
        enabled: canView,
        personal: !context.projection.capabilities.viewAdministration,
        lifetime: context.credentialLifetime,
        ...(targetId ? { targetId } : {}),
    });
    const [communityIndex, setCommunityIndex] = React.useState(false);
    const events = React.useMemo(() => communityIndex
        ? audit.rows.filter(event => event.target?.kind === 'community_index_listing')
        : audit.rows, [audit.rows, communityIndex]);
    const now = Date.now();
    const methods = context.projection.authenticationOptions.methods;
    const methodName = React.useMemo<HomeAuditNames['methodName']>(() => {
        const byId = new Map(methods.map((method) => [method.id, method.displayName ?? method.id]));
        return (id) => byId.get(id) ?? id;
    }, [methods]);

    if (!canView) {
        return (
            <ItemGroup>
                <SurfaceStateCard
                    testID="home-activity-forbidden"
                    kind="denied"
                    size="line"
                    title={t('homeGovernance.forbiddenTitle')}
                    reason={t('homeGovernance.forbiddenBody')}
                />
            </ItemGroup>
        );
    }

    const readFailure = audit.failure ? (
        <ItemGroup>
            <HomePagedReadFailure
                testID="home-activity"
                failure={audit.failure}
                fallback={t('homeGovernance.activity.loadFailed')}
                reload={audit.reload}
                retry={audit.hasMore ? audit.loadMore : audit.reload}
                serverId={context.scope.serverId}
            />
        </ItemGroup>
    ) : null;

    const filter = !targetId && (
        <ItemGroup surface="none">
            <SectionButtonRow>
                <RoundButton
                    testID="home-activity-filter-community-index"
                    size="small"
                    display="inverted"
                    selected={communityIndex}
                    title={t('homeGovernance.activity.areaCommunityIndex')}
                    onPress={() => setCommunityIndex(selected => !selected)}
                />
            </SectionButtonRow>
        </ItemGroup>
    );

    if (audit.rows.length === 0) {
        // The first page's rows hold their place while it is read.
        if (audit.status === 'loading') {
            return (
                <ItemGroup>
                    <ItemLoadStateRows
                        testID="home-activity-loading"
                        state={{ kind: 'loading' }}
                        rows={4}
                        accessibilityLabel={t('homeGovernance.activity.title')}
                    />
                </ItemGroup>
            );
        }
        if (audit.failure) {
            return readFailure;
        }
    }

    return (
        <>
            {filter}
            {events.length ? (
                <ItemGroup surface="none" description={t('homeGovernance.activity.footnote')}>
                    <CollectionRows>
                        {events.map((event) => <HomeActivityRow key={event.id} event={event} now={now} scope={context.scope} methodName={methodName} />)}
                    </CollectionRows>
                </ItemGroup>
            ) : !audit.hasMore && !audit.failure ? (
                <ItemGroup>
                    <EmptyState
                        testID="home-activity-empty"
                        layout="inline"
                        iconName="clock-counter-clockwise"
                        title={t('homeGovernance.activity.emptyTitle')}
                        subtitle={communityIndex ? undefined : t('homeGovernance.activity.emptyBody')}
                    />
                </ItemGroup>
            ) : null}
            {readFailure ?? (audit.hasMore ? (
                // A quiet button under the list (lab `hcActivity-A`), the control Groups and Teams use.
                <ItemGroup surface="none">
                    <SectionButtonRow>
                        <RoundButton
                            testID="home-activity-show-older"
                            size="small"
                            display="inverted"
                            title={t('homeGovernance.activity.showOlder')}
                            loading={audit.status === 'loading_more'}
                            disabled={audit.status === 'loading_more'}
                            onPress={audit.loadMore}
                        />
                    </SectionButtonRow>
                </ItemGroup>
            ) : null)}
        </>
    );
});

/**
 * Who changed what on one Home, and when (plan §3.9, lab `hcActivity-*`): the administration audit
 * trail, newest first, paged with "Show older". The Home scopes the rows to the viewer.
 */
export const HomeAdministrationActivityScreen = React.memo(function HomeAdministrationActivityScreen(
    props: Readonly<{ serverId: string; targetId?: string }>,
) {
    return (
        <HomeAdministrationSection
            serverId={props.serverId}
            title={t('homeGovernance.activity.title')}
            description={t('homeGovernance.pages.activity')}
        >
            {(context) => <ActivityList context={context} targetId={props.targetId || undefined} />}
        </HomeAdministrationSection>
    );
});
