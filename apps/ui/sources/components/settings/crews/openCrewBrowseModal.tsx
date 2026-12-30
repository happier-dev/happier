import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';

import {
    CapabilityAddDetailAction, CapabilityAddModalBody, openCapabilityAddModalHost, type CapabilityAddModalConfig,
} from '@/components/capabilities/add/CapabilityAddModal';
import { CapabilityDetailHeader } from '@/components/capabilities/detail/CapabilityDetailHeader';
import { buildCapabilityCollectionAnatomy } from '@/components/capabilities/row/buildCapabilityCollectionAnatomy';
import { StoreItemMark } from '@/components/store/catalog/StoreItemMark';
import { storeCommunityFacts } from '@/components/store/catalog/storeCommunityFacts';
import { openStoreCrewCopy } from '@/components/store/catalog/storePayloadPreview';
import { useStorePublishDestinations } from '@/components/store/publish/useStorePublishDestinations';
import { storePublishDestinationForSource } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { useRegistrySources } from '@/registries/useRegistrySources';
import { useRegistrySourcesSlotWithSources } from '@/registries/useRegistrySourcesSlot';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { CrewSummary } from './crewEditorActions';
import { crewStoreCopyActions } from './crewStoreCopy';
import { crewCopyCounts, CrewCopyMark, PortableCrewContents } from './PortableCrewContents';
import { preparePortableCrewDraft, type PreparedPortableCrewDraft } from './preparePortableCrewDraft';
import { useCrewBrowse, useCrewCatalogMachineId } from './useCrewBrowse';

type Listing = ReturnType<typeof useCrewBrowse>['listings'][number];
/** A crew whose copy is already here (Happier's own, an installed plugin's), or one the Store reads when it opens. */
type Row =
    | Readonly<{ kind: 'starter' | 'plugin'; key: string; copy: PortableCrewV1; title: string; description?: string | null }>
    | Readonly<{ kind: 'listing'; key: string }> & Listing;

type CrewBrowseParams = Readonly<{
    binding: ServerAccountScopeLifetime;
    /** The reader's crews when Browse opened: a listing they already copied says Added and opens their copy. */
    saved: readonly CrewSummary[];
    onMakeOwn: (draft: PreparedPortableCrewDraft) => void;
    onOpen: (crewId: string) => void;
}>;

const TEST_ID = 'crews.browse';

/** Browse crews other people made, in the one capability Add dialog. Make my own opens a draft; nothing is written here. */
export function openCrewBrowseModal(params: CrewBrowseParams): Readonly<{ close: () => void }> {
    return openCapabilityAddModalHost(CrewBrowseModal, params,
        { title: t('crews.addACrew'), subtitle: t('crews.addACrewHint'), testID: TEST_ID });
}

const rowTitle = (row: Row) => row.kind === 'listing' ? row.item.title : row.title;
const rowDescription = (row: Row) => (row.kind === 'listing' ? row.item.description : row.description)?.trim() || null;
const rowMark = (row: Row, size: number) => row.kind === 'listing'
    ? <StoreItemMark facts={{ kind: 'crew', title: row.item.title, brand: row.item.brandMark, listing: true }} size={size} />
    : <CrewCopyMark copy={row.copy} size={size} />;
function rowFacts(row: Row): string[] {
    if (row.kind !== 'listing') return crewCopyCounts(row.copy);
    // A listing's counts lead with how many people use it.
    const { creator, counts: [uses] } = storeCommunityFacts(row.item);
    return uses ? [...creator, uses] : creator;
}

export function CrewBrowseModal({ binding, saved, onMakeOwn, onOpen, ...modal }: CustomModalInjectedProps & CrewBrowseParams) {
    const { onClose } = modal;
    const { scope } = binding;
    const { theme } = useUnistyles();
    const [query, setQuery] = React.useState('');
    const needle = query.trim();
    const registry = useRegistrySources('crew', true, scope);
    const { destinations } = useStorePublishDestinations(scope);
    const slot = useRegistrySourcesSlotWithSources('crew', registry, { testID: `${TEST_ID}.registries`, lifetime: binding });
    const sourceTitle = React.useCallback((sourceId: string) => registry.sources.find(source => source.id === sourceId)?.title
        ?? t('capabilities.store.unnamedCatalog'), [registry.sources]);
    const machineId = useCrewCatalogMachineId(scope.serverId);
    const { starters, plugins, pluginPhase, pluginFailureReason, listings, store } = useCrewBrowse({
        scope, machineId, enabled: true, query: needle || undefined, sourceIds: slot.sourceIds, saved,
    });

    const { items, groups } = React.useMemo(() => {
        const every = slot.selection === 'all';
        const matches = (row: Row) =>
            `${rowTitle(row)} ${rowDescription(row) ?? ''}`.toLocaleLowerCase().includes(needle.toLocaleLowerCase());
        const happier = every ? starters.map(({ id, copy, title, description }) => ({
            kind: 'starter' as const, key: `starter:${id}`, copy, title, description,
        })).filter(matches) : [];
        const installed = every ? plugins.map(({ id, copy }) => ({
            kind: 'plugin' as const, key: `plugin:${id}`, copy, title: copy.crew.name, description: copy.crew.description,
        })).filter(matches) : [];
        const community: Row[] = [...installed, ...listings.map(listing => ({ kind: 'listing' as const,
            key: JSON.stringify([listing.pointer.sourceId, listing.pointer.itemId]), ...listing }))];
        return { items: [...happier, ...community], groups: [
            { key: 'happier', title: t('crews.fromHappier'), itemKeys: happier.map(row => row.key) },
            { key: 'community', title: every ? t('crews.fromCommunity') : sourceTitle(slot.selection), itemKeys: community.map(row => row.key) },
        ].filter(group => group.itemKeys.length > 0) };
    }, [starters, plugins, listings, needle, slot.selection, sourceTitle]);

    const anatomy = React.useMemo(() => buildCapabilityCollectionAnatomy<Row>({
        title: rowTitle,
        description: rowDescription,
        mark: row => rowMark(row, 20),
        whereSummary: row => row.kind === 'listing' && row.copiedCrewId ? <View style={styles.added}>
            {row.updateAvailable ? null : <Icon name="check" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
            <Text variant="meta" style={styles.quiet}>{t(row.updateAvailable ? 'crews.newerInStore' : 'capabilities.add.added')}</Text>
        </View> : null,
        facts: row => ({ presentation: 'row', extra: rowFacts(row) }),
        accessibilityLabel: rowTitle,
        testID: row => `${TEST_ID}.row.${row.kind === 'listing' ? row.item.itemId : row.key}`,
    }), [theme.colors.text.secondary]);

    const makeOwn = React.useCallback(async (row: Row) => {
        const draft = row.kind === 'listing'
            ? await prepareListing(row.pointer)
            : await preparePortableCrewDraft(row.copy, binding.scope);
        async function prepareListing(pointer: Listing['pointer']) {
            const source = registry.sources.find(entry => entry.id === pointer.sourceId);
            return (await import('@/components/store/community/adoptStoreItem'))
                .prepareStoreCrewDraft(pointer, binding, storePublishDestinationForSource(destinations, source));
        }
        onClose();
        onMakeOwn(draft);
        return null;
    }, [binding, destinations, onClose, onMakeOwn, registry.sources]);
    const detailFooter = React.useCallback((row: Row): ReturnType<CapabilityAddModalConfig<Row>['detailFooter']> => {
        const copied = row.kind === 'listing' ? saved.find(crew => crew.crewId === row.copiedCrewId) : undefined;
        const own = { label: t('crews.makeMyOwn'), onPress: () => makeOwn(row) };
        if (copied) {
            const { primary, other, hint } = crewStoreCopyActions(copied, row.kind === 'listing' && row.updateAvailable, own, () => {
                onClose();
                onOpen(copied.crewId);
            });
            return {
                provenance: <Text variant="meta" style={styles.quiet}>{hint}</Text>,
                primary,
                secondary: <RoundButton testID={`${TEST_ID}.another`} display="secondary" title={other.label}
                    action={async () => { await other.onPress(); }} />,
            };
        }
        return { provenance: <Text variant="meta" style={styles.quiet}>{t('crews.makeOwnHint')}</Text>, primary: own };
    }, [makeOwn, onClose, onOpen, saved]);
    const renderDetail = React.useCallback((row: Row) => row.kind === 'listing'
        ? <CrewListingDetail row={row} sourceTitle={sourceTitle(row.pointer.sourceId)} binding={binding} />
        : <>
            <CrewDetailHeader row={row} facts={[...(row.kind === 'starter' ? [t('crews.fromHappier')] : []), ...rowFacts(row)]} />
            <PortableCrewContents copy={row.copy} scope={scope} testID={`${TEST_ID}.contents`} />
        </>, [binding, scope, sourceTitle]);

    const pluginNotice = !machineId ? { kind: 'empty', title: t('crews.pluginCrewsChooseMachine') } as const
        : pluginPhase === 'unsupported' ? { kind: 'empty', title: t('crews.pluginCrewsUnsupported') } as const
        : pluginPhase === 'error' ? { kind: 'error', title: t('crews.pluginCrewsLoadFailed'),
            reason: pluginFailureReason === 'machine_offline' ? t('pluginSurfaces.state.offline.titleNothingLoaded')
                : pluginFailureReason === 'transport-unavailable' ? t('pluginSurfaces.state.unreachable.title') : undefined } as const
        : pluginPhase === 'loading' || pluginPhase === 'idle' ? { kind: 'loading', title: t('common.loading') } as const
        : null;

    const config: CapabilityAddModalConfig<Row> = {
        title: t('crews.addACrew'), subtitle: t('crews.addACrewHint'), testID: TEST_ID,
        modes: [{ key: 'catalog', label: t('crews.browse'), icon: 'magnifying-glass', kind: 'catalog' }],
        sources: slot.sources,
        catalog: {
            query, onQueryChange: setQuery, searchPlaceholder: t('crews.searchPlaceholder'),
            items, groups, itemKey: row => row.key, anatomy,
            loading: store.loading && items.length === 0,
            footer: slot.selection === 'all' && pluginNotice
                ? <SurfaceStateCard testID={`${TEST_ID}.plugins.state`} size="line" lineLayout="notice" {...pluginNotice} /> : undefined,
            ...(store.hasNextPage ? { loadMore: { label: t('common.more'), loading: false, onPress: store.nextPage } } : {}),
            sourceFailures: [
                // The whole read failed: Happier's own crews stay, and the Store says so with its own Retry.
                ...(store.error && store.sourceFailures.length === 0
                    ? [{ sourceId: 'store', message: t('common.unavailable'), onRetry: store.refresh }] : []),
                ...store.sourceFailures.map(failure => ({ sourceId: failure.sourceId, onRetry: failure.onRetry,
                    message: `${sourceTitle(failure.sourceId)} · ${failure.message}` })),
            ],
            empty: <View style={styles.empty} testID={`${TEST_ID}.empty`}>
                <Text variant="body" style={styles.quiet}>{needle ? t('crews.noCrewMatch', { query: needle }) : t('common.noMatches')}</Text>
                {needle ? <RoundButton testID={`${TEST_ID}.clear`} size="small" display="secondary" title={t('common.clearSearch')}
                    onPress={() => setQuery('')} /> : null}
            </View>,
        },
        renderDetail,
        detailFooter,
    };
    return <CapabilityAddModalBody {...modal} config={config} />;
}

function CrewDetailHeader({ row, facts }: Readonly<{ row: Row; facts: string[] }>) {
    return <>
        <CapabilityDetailHeader testID={`${TEST_ID}.header`} title={rowTitle(row)} purpose={rowDescription(row) ?? undefined}
            mark={rowMark(row, 28)} facts={{ extra: facts }} />
        <CapabilityAddDetailAction />
    </>;
}

/** A listing's copy is read only while its details are open, at the version the row shows. */
function CrewListingDetail({ row, sourceTitle, binding }: Readonly<{
    row: Extract<Row, { kind: 'listing' }>; sourceTitle: string; binding: ServerAccountScopeLifetime;
}>) {
    const read = useRegistryItem({ kind: 'crew', ...row.pointer }, true, { scope: binding.scope });
    const copy = React.useMemo(() => read.item ? openStoreCrewCopy(read.item.payload) : null, [read.item]);
    const license = (read.item?.summary ?? row.item).license?.trim();
    return <>
        <CrewDetailHeader row={row} facts={[sourceTitle, ...storeCommunityFacts(row.item).creator,
            t('crews.version', { version: row.pointer.version }), ...(license ? [license] : [])]} />
        {copy ? <PortableCrewContents copy={copy} scope={binding.scope} testID={`${TEST_ID}.contents`} />
            : <SurfaceStateCard testID={`${TEST_ID}.contents.state`} size="line" kind={read.loading ? 'loading' : 'error'}
                title={read.loading ? t('common.loading') : t('common.unavailable')}
                action={read.loading ? undefined : { label: t('common.retry'), onPress: read.refresh }} />}
    </>;
}

const styles = StyleSheet.create(theme => ({
    added: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    quiet: { color: theme.colors.text.secondary },
    empty: { alignItems: 'center', gap: theme.space.s12, paddingVertical: theme.space.s32 },
}));
