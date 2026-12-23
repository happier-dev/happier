import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { HappierCollectionListMark } from '@happier-dev/plugin-ui/presentation';

import { groupArtifactsByOwner } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useArtifactOwnerFilter } from '@/components/artifacts/owner/useArtifactOwnerFilter';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleMark } from '@/components/roles/catalog/useRoleMark';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Item } from '@/components/ui/lists/Item';
import { CollectionDraftRow, CollectionList } from '@/components/ui/lists/collection/CollectionList';
import { roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { newRoleRoute, resolveRoleCollectionSelection, roleRoute } from './roleCollectionRoutes';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { RoleCollectionList } from './RoleCollectionList';

/** The roles migrated from 0.2 sub-agents guidance, named once under the list (lab `settings-R3`). */
export function readMigratedRoleNames(entries: ReadonlyArray<RoleCatalogEntry>): readonly string[] {
    return entries.filter((entry) => entry.migratedFromV0_2).map((entry) => roleDisplayName(entry.role));
}

/** A new role starts as a session role with no engine of its own, and is marked as one. */
const DRAFT_ROLE_MARK = { runsAs: { kind: 'session' } } as const;

/** The collection offers a search field only once it no longer fits at a glance. */
const SEARCH_THRESHOLD = 8;

export function openRoleCollectionHref(router: ReturnType<typeof useRouter>, href: string, replace: boolean, tag: string) {
    const result = runGuardedNavigation(() => (replace ? router.replace(href as never) : router.push(href as never)));
    if (result !== true) fireAndForget(result, { tag });
}

type RoleGroup = Readonly<{ id: string; title: string; entries: readonly RoleCatalogEntry[] }>;

export function useRoleCollectionView(entries: readonly RoleCatalogEntry[], query: string) {
    const inventory = React.useMemo(() => {
        const builtIn: RoleCatalogEntry[] = [];
        const plugins: RoleCatalogEntry[] = [];
        const authored: RoleCatalogEntry[] = [];
        const teamNames = new Map<string, string>();
        for (const entry of entries) {
            if (entry.source === 'built_in') builtIn.push(entry);
            else if (entry.source === 'plugin') plugins.push(entry);
            else {
                authored.push(entry);
                if (entry.owner?.kind === 'team' && entry.ownerDisplayName) teamNames.set(entry.owner.teamId, entry.ownerDisplayName);
            }
        }
        const ownerGroups = groupArtifactsByOwner(authored, entry => ({
            yours: entry.source === 'user', teamId: entry.owner?.kind === 'team' ? entry.owner.teamId : null,
        }), teamId => teamNames.get(teamId) ?? null);
        return { ownerGroups, groups: [
            { id: 'built_in', title: t('roles.settings.groupBuiltIn'), entries: builtIn },
            ...ownerGroups.map(group => ({ id: group.key, title: group.title, entries: group.items })),
            { id: 'plugin', title: t('roles.settings.groupPlugins'), entries: plugins },
        ] satisfies readonly RoleGroup[] };
    }, [entries]);
    const { owner, picker } = useArtifactOwnerFilter(inventory.ownerGroups, 'settings.roles.ownerFilter');
    const groups = React.useMemo(() => {
        const needle = query.trim().toLocaleLowerCase();
        return inventory.groups.flatMap(group => {
            if (owner && group.id !== owner) return [];
            const matches = needle ? group.entries.filter(entry => roleDisplayName(entry.role).toLocaleLowerCase().includes(needle)) : group.entries;
            return matches.length > 0 ? [{ ...group, entries: matches }] : [];
        });
    }, [inventory, owner, query]);
    return { groups, picker };
}

/**
 * The rail beside a role's detail. Selection comes from the route; the draft of a new role sits on
 * top while its editor is open, and a note explains roles migrated from 0.2 sub-agents guidance.
 */
export const RoleCollectionRail = React.memo(function RoleCollectionRail() {
    const roleDraftTitle = useCollectionDraftTitle();
    const router = useRouter();
    const pathname = usePathname().replace(/\/+$/, '');
    const selection = resolveRoleCollectionSelection(pathname);
    const addRole = () => openRoleCollectionHref(router, newRoleRoute(), selection.kind !== 'none', 'RoleCollectionRail.add');
    usePublishPageCreateAction({ label: t('roles.settings.newRole'), testID: 'settings.roles.rail.add', onPress: addRole });
    const catalog = useRoleCatalog();
    const roleMark = useRoleMark();
    const [query, setQuery] = React.useState('');
    const searchable = catalog.entries.length > SEARCH_THRESHOLD;
    const { groups, picker } = useRoleCollectionView(catalog.entries, searchable ? query : '');
    const migratedNames = readMigratedRoleNames(catalog.entries);
    const selectedRoleId = selection.kind === 'role' ? selection.roleId : null;

    return (
        <CollectionList
            testID="settings.roles.rail"
            title={t('roles.rail.label')}
            count={catalog.status === 'ready' ? catalog.entries.length : undefined}
            viewOptions={picker}
            headerAction={(
                <IconButton
                    testID="settings.roles.rail.add"
                    shortcutCommandId="session.new"
                    iconName="plus"
                    accessibilityLabel={t('roles.settings.newRole')}
                    tooltip={t('roles.settings.newRole')}
                    variant="plain"
                    onPress={addRole}
                />
            )}
            search={searchable ? {
                value: query,
                onChangeText: setQuery,
                placeholder: t('roles.rail.searchPlaceholder'),
                testID: 'settings.roles.rail.search',
            } : null}
            scrollContent={<RoleCollectionList
                groups={groups}
                allEntries={catalog.entries}
                presentation="rail"
                selectedRoleId={selectedRoleId}
                onOpen={roleId => openRoleCollectionHref(router, roleRoute(roleId), selection.kind !== 'none', 'RoleCollectionRail.open')}
                header={selection.kind === 'draft' ? (
                <CollectionDraftRow
                    rowRole="item"
                    testID="settings.roles.rail.draft"
                    titles={roleDraftTitle}
                    placeholder={t('roles.settings.newRoleName')}
                    mark={(
                        <HappierCollectionListMark>
                            {roleMark(DRAFT_ROLE_MARK, 20)}
                        </HappierCollectionListMark>
                    )}
                />
                ) : null}
                empty={groups.length === 0 ? (
                // Loading, failed and empty are the rail's one quiet line (as every settings collection rail).
                <EmptyState
                    testID={catalog.status === 'loading' ? 'settings.roles.rail.loading' : 'settings.roles.rail.empty'}
                    layout="line"
                    lineLoading={catalog.status === 'loading'}
                    title={catalog.status === 'loading' ? t('common.loading') : catalog.status === 'failed'
                        ? t('roles.settings.loadFailed')
                        : searchable && query.trim() ? t('common.noMatches') : t('roles.rail.empty')}
                />
                ) : null}
                footer={migratedNames.length > 0 ? (
                <Item
                    testID="settings.roles.rail.migratedNote"
                    title={t('roles.settings.migratedNote', { names: migratedNames })}
                    titleLines={0}
                    density="compact"
                    showChevron={false}
                    mode="info"
                />
                ) : null}
            />}
        />
    );
});
