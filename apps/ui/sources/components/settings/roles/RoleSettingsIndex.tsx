import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { Redirect, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { resolveHappierCollectionInitialKey, useHappierCollectionIndexView } from '@happier-dev/plugin-ui/presentation';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemAddRow } from '@/components/ui/lists/ItemAddRow';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { CollectionLandingState } from '@/components/ui/lists/collection/CollectionLandingState';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { openRoleCollectionHref, readMigratedRoleNames, useRoleCollectionView } from './RoleCollectionRail';
import { RoleCollectionList } from './RoleCollectionList';
import { newRoleRoute, readLastVisitedRoleId, roleRoute } from './roleCollectionRoutes';

/**
 * `/settings/roles`. Beside the rail a role is always selected, so the index lands on one. Where no
 * rail shows, the index is the role list and each role pushes its detail.
 */
export const RoleSettingsIndex = React.memo(function RoleSettingsIndex() {
    const view = useHappierCollectionIndexView();
    if (view === 'pending') return null;
    if (view === 'land') return <RoleCollectionLanding />;
    return <RoleCollectionPage />;
});

const RoleCollectionLanding = React.memo(function RoleCollectionLanding() {
    const router = useRouter();
    const addRole = () => openRoleCollectionHref(router, newRoleRoute(), false, 'RoleCollectionLanding.add');
    usePublishPageCreateAction({ label: t('roles.settings.newRole'), testID: 'settings.roles.page.add', onPress: addRole });
    const catalog = useRoleCatalog();
    const landingId = resolveHappierCollectionInitialKey({
        keys: catalog.entries.map((entry) => entry.roleId),
        lastVisited: readLastVisitedRoleId(),
    });
    if (!landingId) {
        return (
            <CollectionLandingState
                testID="settings.roles.landing"
                kind={catalog.status === 'ready' ? 'empty' : catalog.status === 'failed' ? 'error' : 'loading'}
                title={catalog.status === 'ready' ? t('roles.rail.empty')
                    : catalog.status === 'failed' ? t('roles.settings.loadFailed') : t('common.loading')}
                reason={catalog.status === 'ready' ? t('roles.settings.description') : undefined}
                action={catalog.status === 'ready' ? {
                    label: t('roles.settings.newRole'),
                    shortcutCommandId: 'session.new',
                    onPress: addRole,
                } : catalog.status === 'failed' ? { label: t('common.retry'), onPress: catalog.refresh } : undefined}
            />
        );
    }
    return <Redirect href={roleRoute(landingId) as never} />;
});

const RoleCollectionPage = React.memo(function RoleCollectionPage() {
    const phone = useDeviceType() === 'phone';
    const router = useRouter();
    const addRole = () => openRoleCollectionHref(router, newRoleRoute(), false, 'RoleCollectionPage.add');
    usePublishPageCreateAction({ label: t('roles.settings.newRole'), testID: 'settings.roles.page.add', onPress: addRole });
    const catalog = useRoleCatalog();
    const { groups, picker } = useRoleCollectionView(catalog.entries, '');
    const migratedNames = readMigratedRoleNames(catalog.entries);
    return (
        <ItemList testID="settings.roles.page">
            {phone ? <SettingsPageHeader description={t('roles.settings.description')} /> : null}
            {picker ? <ItemGroup surface="none">{picker}</ItemGroup> : null}
            <RoleCollectionList groups={groups} allEntries={catalog.entries} presentation="page"
                onOpen={roleId => openRoleCollectionHref(router, roleRoute(roleId), false, 'RoleCollectionPage.open')} />
            {migratedNames.length > 0 ? (
                <Item
                    testID="settings.roles.page.migratedNote"
                    title={t('roles.settings.migratedNote', { names: migratedNames })}
                    titleLines={0}
                    showChevron={false}
                    mode="info"
                />
            ) : null}
            {catalog.status !== 'ready' && groups.length === 0 ? (
                <SurfaceStateCard
                    testID={catalog.status === 'loading' ? 'settings.roles.page.loading' : 'settings.roles.page.failed'}
                    kind={catalog.status === 'loading' ? 'loading' : 'error'}
                    title={catalog.status === 'loading' ? t('common.loading') : t('roles.settings.loadFailed')}
                    action={catalog.status === 'failed' ? { label: t('common.retry'), onPress: catalog.refresh } : undefined}
                />
            ) : null}
            <ItemGroup>
                <ItemAddRow
                    testID="settings.roles.page.add"
                    title={t('roles.settings.newRole')}
                    onPress={addRole}
                />
            </ItemGroup>
        </ItemList>
    );
});
