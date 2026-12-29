import { usePageCreateButton } from '@/components/navigation/mobile/chrome/usePageCreateButton';
import * as React from 'react';
import { View } from 'react-native';
import { Redirect, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ArtifactOwnerGroupFacts } from '@happier-dev/plugin-ui';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { SettingsCollectionLayout } from '@/components/settings/shell/SettingsCollectionLayout';
import { groupArtifactsByOwner, readArtifactRowOwnerCaption, type ArtifactOwnerGroup } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useArtifactOwnerFilter } from '@/components/artifacts/owner/useArtifactOwnerFilter';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import {
    resolveSettingsNestedRouteName,
    type SettingsNestedNavigator,
} from '@/components/settings/navigation/settingsRouteRegistry';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useArtifacts, useStorage } from '@/sync/domains/state/storage';
import {
    isArtifactInventoryLoaded,
    isArtifactInventoryReady,
    PROMPT_LIBRARY_ARTIFACT_KINDS,
} from '@/sync/domains/artifacts/artifactInventory';
import { usePromptLibraryCatalogValue } from '@/sync/store/usePromptLibraryCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { invalidatePromptLibraryCatalogProjection } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    buildPromptLibraryCollection,
    buildPromptTemplateCollection,
    promptCollectionDraftHref,
    promptCollectionItemHref,
    promptCollectionRoot,
    readLastVisitedPromptCollectionId,
    recordPromptCollectionVisit,
    resolvePromptCollectionLandingId,
    resolvePromptCollectionRoute,
    type PromptCollection,
    type PromptCollectionKind,
    type PromptCollectionRow,
    type PromptCollectionGroup,
    groupRowsByFolder,
} from './promptCollectionModel';
import { PromptInventoryRetryContext } from './PromptInventoryRetryContext';
import { CollectionDraftRow, CollectionList, CollectionListGroupLabel, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import {
    joinHappierFacts,
    useHappierCollectionIndexView,
    useHappierCollectionLayout,
} from '@happier-dev/plugin-ui/presentation';

/** The collection offers a search field only once it no longer fits at a glance. */
const SEARCH_THRESHOLD = 8;
/** The narrowest editor that still fits a field beside its label. */
const PROMPT_DETAIL_MIN_WIDTH_PX = 480;

const NAVIGATORS: Readonly<Record<Exclude<PromptCollectionKind, 'bundle'>, SettingsNestedNavigator>> = {
    doc: 'prompts/docs',
    template: 'prompts/templates',
};

function collectionCopy(kind: PromptCollectionKind) {
    switch (kind) {
        case 'doc': return {
            title: t('promptLibrary.prompts'),
            description: t('promptLibrary.surface.docsDescription'),
            add: t('promptLibrary.surface.addPrompt'),
            draft: t('promptLibrary.newPrompt'),
            search: t('promptLibrary.surface.searchPrompts'),
            emptyTitle: t('promptLibrary.noPrompts'),
            emptySubtitle: t('promptLibrary.noPromptsSubtitle'),
            untitled: t('promptLibrary.untitledPrompt'),
            testID: 'promptLibrary.collection.doc',
        } as const;
        case 'bundle': return {
            title: t('promptLibrary.skills'),
            description: t('promptLibrary.surface.skillsDescription'),
            add: t('promptLibrary.surface.addSkill'),
            draft: t('promptLibrary.newSkill'),
            search: t('promptLibrary.surface.searchSkills'),
            emptyTitle: t('promptLibrary.noSkills'),
            emptySubtitle: t('promptLibrary.noSkillsSubtitle'),
            untitled: t('promptLibrary.untitledSkill'),
            testID: 'promptLibrary.collection.bundle',
        } as const;
        case 'template': return {
            title: t('promptLibrary.templates'),
            description: t('promptLibrary.surface.templatesDescription'),
            add: t('promptLibrary.surface.addTemplate'),
            draft: t('promptLibrary.newTemplate'),
            search: t('promptLibrary.surface.searchTemplates'),
            emptyTitle: t('promptLibrary.templatesEmptyTitle'),
            emptySubtitle: t('promptLibrary.templatesEmptySubtitle'),
            untitled: t('promptLibrary.newTemplate'),
            testID: 'promptLibrary.collection.template',
        } as const;
    }
}

type FiledPrompt = Readonly<{ row: PromptCollectionRow; folder: Readonly<{ id: string | null; title: string | null }>; owner: ArtifactOwnerGroupFacts }>;
const EMPTY_OWNERS: readonly ArtifactOwnerGroup<FiledPrompt>[] = Object.freeze([]);

/** The items of one prompt collection, filtered by `query`, grouped by folder where that says something. */
export function usePromptCollection(kind: PromptCollectionKind, query: string): PromptCollection & Readonly<{
    status: 'loading' | 'ready' | 'unavailable';
    stale: boolean;
    ownerGroups: readonly ArtifactOwnerGroup<FiledPrompt>[];
    retry?: () => void | Promise<void>;
}> {
    const isTemplate = kind === 'template';
    const artifacts = useArtifacts(isTemplate ? 'none' : 'promptLibrary');
    const inventoryStatus = useStorage(state => {
        if (isTemplate) return 'ready';
        if (!state.isDataReady) return 'loading';
        if (isArtifactInventoryLoaded(state, PROMPT_LIBRARY_ARTIFACT_KINDS)) return 'ready';
        return isArtifactInventoryReady(state, PROMPT_LIBRARY_ARTIFACT_KINDS) ? 'unavailable' : 'loading';
    });
    const retryInventory = React.useContext(PromptInventoryRetryContext);
    const scope = useAccountSettingsScope();
    const { value: folders } = usePromptLibraryCatalogValue('folders', isTemplate ? null : scope);
    const invocations = usePromptLibraryCatalogValue('invocations', isTemplate ? scope : null);
    const untitled = kind === 'doc' ? t('promptLibrary.untitledPrompt') : t('promptLibrary.untitledSkill');
    const allDocuments = React.useMemo(() => kind === 'doc'
        ? buildPromptLibraryCollection({ kind, artifacts, folders, query: '', untitledTitle: untitled })
        : undefined, [artifacts, folders, kind, untitled]);
    const collection = React.useMemo(() => (isTemplate
        ? buildPromptTemplateCollection({ invocations: invocations.value, query })
        : (query === '' ? allDocuments : undefined)
            ?? buildPromptLibraryCollection({ kind, artifacts, folders, query, untitledTitle: untitled })),
    [allDocuments, artifacts, folders, invocations.value, isTemplate, kind, query, untitled]);
    const ownerGroups = React.useMemo(() => {
        if (!allDocuments) return EMPTY_OWNERS;
        const byId = new Map(artifacts.map(artifact => [artifact.id, artifact]));
        return groupArtifactsByOwner(allDocuments.groups.flatMap(group => group.rows.map((row): FiledPrompt => {
            const artifact = byId.get(row.id);
            return { row, folder: group, owner: { teamId: artifact?.owner?.kind === 'team' ? artifact.owner.teamId : null,
                teamName: artifact?.ownerDisplayName, yours: readArtifactAccessCapabilities(artifact).isOwner } };
        })), ({ owner }) => owner).map(group => ({ ...group, items: group.items.map(item => {
            const caption = readArtifactRowOwnerCaption(item.owner, item.owner.teamName, group.key);
            return caption ? { ...item, row: { ...item.row, subtitle: joinHappierFacts(caption, item.row.subtitle) } } : item;
        }) }));
    }, [allDocuments, artifacts]);
    const retryCatalog = React.useCallback(async () => {
        if (scope) await invalidatePromptLibraryCatalogProjection(scope);
    }, [scope]);
    const status = isTemplate ? invocations.status : inventoryStatus;
    const stale = isTemplate ? invocations.stale : inventoryStatus !== 'ready';
    const retry = isTemplate ? (scope ? retryCatalog : undefined) : retryInventory;
    return React.useMemo(() => ({ ...collection, status, stale, ownerGroups, retry }),
        [collection, status, stale, ownerGroups, retry]);
}

type VisiblePromptGroup = PromptCollectionGroup & Readonly<{ ownerTitle?: string; title: string | null }>;

function usePromptCollectionOwnerView(collection: ReturnType<typeof usePromptCollection>, query: string, testID: string) {
    const { ownerGroups } = collection;
    const { owner, picker } = useArtifactOwnerFilter(ownerGroups, testID);
    const groups = React.useMemo<readonly VisiblePromptGroup[]>(() => {
        if (ownerGroups.length === 0) return collection.groups.map(group => ({
            ...group, title: collection.groups.length > 1 ? group.title ?? t('promptLibrary.surface.noFolder') : null,
        }));
        const matches = query === '' ? null : new Set(collection.groups.flatMap(group => group.rows.map(row => row.id)));
        return ownerGroups.filter(group => owner === undefined || group.key === owner).flatMap(group => {
            const folders = groupRowsByFolder(matches ? group.items.filter(({ row }) => matches.has(row.id)) : group.items);
            const showOwner = ownerGroups.length > 1 || group.key !== 'yours';
            return folders.map((folder, index) => ({
                id: group.key + ':' + (folder.id ?? 'unfiled'), rows: folder.rows,
                title: folder.title ?? (folders.length > 1 ? t('promptLibrary.surface.noFolder') : null),
                ...(index === 0 && showOwner ? { ownerTitle: group.title } : {}),
            }));
        });
    }, [collection.groups, owner, ownerGroups, query]);
    return { groups, picker };
}

/** Readiness comes from the catalog/artifact owner, never from an empty projected array. */
const PromptCollectionReadState = React.memo(function PromptCollectionReadState(props: Readonly<{
    kind: PromptCollectionKind;
    collection: ReturnType<typeof usePromptCollection>;
}>) {
    const { collection } = props;
    if (collection.status === 'ready' && !collection.stale) return null;
    const copy = collectionCopy(props.kind);
    const loading = collection.status === 'loading';
    const title = t(loading ? 'common.loading' : 'common.error');
    const action = !loading && collection.retry ? { label: t('common.retry'), onPress: collection.retry } : undefined;
    return collection.total > 0 ? (
        <SurfaceFreshnessLine testID={`${copy.testID}.freshness`} reason={title} busy={loading} action={action} />
    ) : (
        <SurfaceStateCard testID={`${copy.testID}.readState`} kind={loading ? 'loading' : 'unavailable'} title={title} action={action} />
    );
});

function openHref(router: ReturnType<typeof useRouter>, href: string, replace: boolean, tag: string) {
    if (replace) {
        const result = runGuardedNavigation(() => router.replace(href as never));
        if (result !== true) fireAndForget(result, { tag });
    } else {
        router.push(href as never);
    }
}

/** The collection's "+": a new item as a selected draft at the top of the list, its editor beside it. */
function usePromptCollectionAddButton(kind: PromptCollectionKind): React.ReactElement | null {
    const router = useRouter();
    const pathname = usePathname();
    const copy = collectionCopy(kind);
    const route = resolvePromptCollectionRoute(kind, pathname);
    const besideDetail = useHappierCollectionLayout()?.mode === 'split' && route !== null && route.kind !== 'index';
    return usePageCreateButton({ label: copy.add, testID: `${copy.testID}.add`,
        onPress: () => openHref(router, promptCollectionDraftHref(kind), besideDetail, 'PromptCollection.add') });
}

const PromptCollectionDraftRow = React.memo(function PromptCollectionDraftRow(props: Readonly<{ kind: PromptCollectionKind }>) {
    const titles = useCollectionDraftTitle();
    const copy = collectionCopy(props.kind);
    return (
        <CollectionDraftRow
            rowRole="item"
            testID={`${copy.testID}.draft`}
            titles={titles}
            placeholder={copy.draft}
            mark={null}
        />
    );
});

/** The rail beside a prompt, skill or template, grouped by folder when any item has one. */
export const PromptCollectionRail = React.memo(function PromptCollectionRail(props: Readonly<{ kind: PromptCollectionKind }>) {
    const router = useRouter();
    const pathname = usePathname();
    const copy = collectionCopy(props.kind);
    const [query, setQuery] = React.useState('');
    const collection = usePromptCollection(props.kind, query);
    const addButton = usePromptCollectionAddButton(props.kind);
    const route = resolvePromptCollectionRoute(props.kind, pathname);
    const selectedId = route?.kind === 'item' ? route.id : null;
    const { groups, picker } = usePromptCollectionOwnerView(collection, query, `${copy.testID}.ownerFilter`);
    React.useEffect(() => {
        if (selectedId) recordPromptCollectionVisit(props.kind, selectedId);
    }, [props.kind, selectedId]);
    const hasMatches = groups.length > 0;
    const renderRow = (row: PromptCollectionRow) => {
        const href = promptCollectionItemHref(props.kind, row.id);
        return (
            <WorkspaceDestinationRow key={row.id} href={href} entityTitle={row.title}>{actions => (
                <Item
                    rowRole={props.kind === 'template' ? 'catalogRow' : 'item'}
                    testID={`${copy.testID}.row.${row.id}`}
                    title={row.title}
                    subtitle={row.subtitle}
                    selected={row.id === selectedId}
                    density="compact"
                    showChevron={false}
                    pressableStyle={collectionListStyles.row}
                    onPress={() => openHref(router, href, route?.kind !== 'index', 'PromptCollectionRail.open')}
                    onLongPress={actions.openMenu}
                />
            )}</WorkspaceDestinationRow>
        );
    };
    return (
        <CollectionList
            testID={`${copy.testID}.rail`}
            title={copy.title}
            count={collection.status === 'ready' && !collection.stale ? collection.total : undefined}
            headerAction={addButton}
            search={collection.total > SEARCH_THRESHOLD ? {
                testID: `${copy.testID}.search`,
                value: query,
                onChangeText: setQuery,
                placeholder: copy.search,
            } : null}
        >
            {picker}
            <PromptCollectionReadState kind={props.kind} collection={collection} />
            {route?.kind === 'draft' ? <PromptCollectionDraftRow kind={props.kind} /> : null}
            {/* Known to be empty (never while it is still being read): one line, like the MCP and Skills rails. */}
            {collection.status === 'ready' && !collection.stale && collection.total === 0 && route?.kind !== 'draft' ? (
                <EmptyState testID={`${copy.testID}.railEmpty`} layout="line" title={copy.emptyTitle} />
            ) : null}
            {collection.total > 0 && !hasMatches ? (
                <Item title={t('common.noMatches')} mode="info" />
            ) : null}
            {groups.map((group, index) => (
                <React.Fragment key={group.id ?? 'loose'}>
                    {group.ownerTitle ? <CollectionListGroupLabel title={group.ownerTitle} first={index === 0 && route?.kind !== 'draft'} /> : null}
                    {group.title ? (
                        <CollectionListGroupLabel
                            title={group.title}
                            count={group.rows.length}
                            level={group.ownerTitle ? 'subgroup' : undefined}
                            first={index === 0 && route?.kind !== 'draft'}
                        />
                    ) : null}
                    {group.rows.map(renderRow)}
                </React.Fragment>
            ))}
        </CollectionList>
    );
});

/** An empty collection's invitation to add its first item. */
const PromptCollectionEmpty = React.memo(function PromptCollectionEmpty(props: Readonly<{ kind: PromptCollectionKind }>) {
    const router = useRouter();
    const { theme } = useUnistyles();
    const copy = collectionCopy(props.kind);
    return (
        <EmptyState
            testID={`${copy.testID}.empty`}
            variant="add"
            scene={props.kind === 'bundle' ? undefined : 'ideas'}
            icon={<Icon name="plus" size={20} color={theme.colors.text.secondary} />}
            title={copy.emptyTitle}
            subtitle={copy.emptySubtitle}
            action={(
                <RoundButton
                    testID={`${copy.testID}.emptyAdd`}
                    size="small"
                    display="secondary"
                    title={copy.add}
                    onPress={() => openHref(router, promptCollectionDraftHref(props.kind), false, 'PromptCollection.emptyAdd')}
                />
            )}
        />
    );
});

/**
 * A collection's index route. Beside the rail an item is always selected, so it lands on the last
 * opened or the first item (an empty collection invites the first one instead); where no rail shows,
 * the index is the list itself and each row pushes its editor.
 */
export const PromptCollectionIndex = React.memo(function PromptCollectionIndex(props: Readonly<{ kind: PromptCollectionKind }>) {
    const view = useHappierCollectionIndexView();
    if (view === 'pending') return null;
    if (view === 'land') return <PromptCollectionLanding kind={props.kind} />;
    return <PromptCollectionPage kind={props.kind} />;
});

const PromptCollectionLanding = React.memo(function PromptCollectionLanding(props: Readonly<{ kind: PromptCollectionKind }>) {
    const collection = usePromptCollection(props.kind, '');
    const landingId = resolvePromptCollectionLandingId(collection, readLastVisitedPromptCollectionId(props.kind));
    if (landingId) return <Redirect href={promptCollectionItemHref(props.kind, landingId) as never} />;
    return (
        <ItemList>
            <View style={styles.emptyPane}>
                {collection.status === 'ready' && !collection.stale ? (
                    <PromptCollectionEmpty kind={props.kind} />
                ) : (
                    <PromptCollectionReadState kind={props.kind} collection={collection} />
                )}
            </View>
        </ItemList>
    );
});

/** The list as a page, where no rail shows (phones, narrow windows). */
const PromptCollectionPage = React.memo(function PromptCollectionPage(props: Readonly<{ kind: PromptCollectionKind }>) {
    const router = useRouter();
    const addButton = usePromptCollectionAddButton(props.kind);
    const copy = collectionCopy(props.kind);
    const [query, setQuery] = React.useState('');
    const collection = usePromptCollection(props.kind, query);
    const { groups, picker } = usePromptCollectionOwnerView(collection, query, `${copy.testID}.ownerFilter`);
    return (
        <ItemList keyboardShouldPersistTaps="handled">
            <SettingsPageHeader
                testID={`${copy.testID}.header`}
                description={copy.description}
                actions={addButton}
            />
            <PromptCollectionReadState kind={props.kind} collection={collection} />
            {picker}
            {collection.total > SEARCH_THRESHOLD ? (
                <CompactSearchField
                    testID={`${copy.testID}.search`}
                    value={query}
                    onChangeText={setQuery}
                    placeholder={copy.search}
                    placement="page"
                />
            ) : null}
            {collection.total === 0 ? (
                collection.status === 'ready' && !collection.stale ? (
                    <ItemGroup surface="none">
                        <PromptCollectionEmpty kind={props.kind} />
                    </ItemGroup>
                ) : null
            ) : groups.length === 0 ? (
                <ItemGroup>
                    <Item title={t('common.noMatches')} mode="info" />
                </ItemGroup>
            ) : groups.map((group) => (
                <React.Fragment key={group.id ?? 'loose'}>
                {group.ownerTitle ? <CollectionListGroupLabel title={group.ownerTitle} /> : null}
                <ItemGroup title={group.title ?? undefined}>
                    {group.rows.map((row) => {
                        const href = promptCollectionItemHref(props.kind, row.id);
                        return (
                            <WorkspaceDestinationRow key={row.id} href={href} entityTitle={row.title}>{actions => (
                                <Item
                                    testID={`${copy.testID}.row.${row.id}`}
                                    title={row.title}
                                    subtitle={row.subtitle}
                                    onPress={() => openHref(router, href, false, 'PromptCollectionPage.open')}
                                    onLongPress={actions.openMenu}
                                />
                            )}</WorkspaceDestinationRow>
                        );
                    })}
                </ItemGroup>
                </React.Fragment>
            ))}
        </ItemList>
    );
});

/**
 * Prompts, skills or templates beside the selected item's editor (wide), or the list pushing each
 * editor (narrow). The editor stack stays mounted across the change, so an open draft keeps its edits.
 */
export const PromptCollectionLayout = React.memo(function PromptCollectionLayout(props: Readonly<{ kind: Exclude<PromptCollectionKind, 'bundle'> }>) {
    const navigator = NAVIGATORS[props.kind];
    const resolveChildRoute = React.useCallback(
        (pathname: string) => resolveSettingsNestedRouteName(navigator, pathname) ?? 'index',
        [navigator],
    );
    return (
        <SettingsCollectionLayout
            navigator={navigator}
            rootPathname={promptCollectionRoot(props.kind)}
            resolveChildRoute={resolveChildRoute}
            rail={<PromptCollectionRail kind={props.kind} />}
            railWidth="standard"
            detailMinWidthPx={PROMPT_DETAIL_MIN_WIDTH_PX}
            testID={`settings-prompts-${props.kind}`}
        />
    );
});

const styles = StyleSheet.create(() => ({
    emptyPane: {
        paddingHorizontal: 24,
        paddingTop: 48,
    },
}));
