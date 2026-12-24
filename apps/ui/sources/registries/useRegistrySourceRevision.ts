import { listAppRegistrySources } from '@/registries/appRegistrySources';
import * as React from 'react';
import { type RegistryKindV1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { selectRegistrySources } from './registrySourceSelection';
import { useHomeCommunitySource } from './homeCommunitySource';
import { usePromptLibraryCatalogSelection } from '@/sync/store/usePromptLibraryCatalog';
import type { PromptLibraryCatalogValueSnapshot } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { useAppShellPluginUiProjection, useAppShellPluginUiProjectionSubscription } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { projectPluginRegistrySources } from './pluginRegistrySources';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { registrySourceRevision } from './registrySourceRevision';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentAppShellPluginUiProjection, readCurrentAppShellRegistrySourcesPending, subscribeCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';

const noSubscription = () => () => {};

type RegistrySourceSelection = Readonly<{ fingerprint: string; priorFingerprint: string; consumedIds: readonly string[] | null;
    resolving: boolean; titles: readonly (readonly [string, string])[] }>;

/** Selected reads retire only with their consumed source; source-list readers consume the whole row. */
export function useRegistrySourceRevision(enabled = true, sourceIds?: readonly string[], scope?: ServerAccountScope): string {
    return useRegistrySourceSelection(enabled, sourceIds, undefined, scope).revision;
}

/** Lists acquire additions as a new selection, retaining unchanged source pages while it settles. */
export function useRegistryListSourceSelection(kind: RegistryKindV1 | undefined, enabled = true, sourceIds?: readonly string[], scope?: ServerAccountScope) {
    return useRegistrySourceSelection(enabled, sourceIds, kind, scope);
}

/** The exact Action acquires its Account row. Only an unanswered plugin source can hold the read here. */
export function useRegistryItemSourceSelection(kind: RegistryKindV1, enabled: boolean, sourceIds: readonly string[], scope?: ServerAccountScope) {
    return useRegistrySourceSelection(enabled, sourceIds, kind, scope, { exactItem: true });
}

/** A selected listing consumes its configured descriptor without acquiring the source-list catalog. */
export function useRegistrySourceDescriptor(sourceId: string, enabled = true, scope?: ServerAccountScope): RegistrySourceDescriptorV1 | undefined {
    const presented = useLayoutPresentationActive();
    const active = enabled && presented;
    const projection = useAppShellPluginUiProjectionSubscription();
    const readPluginSources = React.useCallback(() => registrySourceRevision(
        projectPluginRegistrySources(
            scope
                ? readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true })
                : projection.getSnapshot().pluginUiProjection,
        ), [sourceId]), [projection, scope?.serverId, scope?.accountId, sourceId]);
    const subscribePluginSources = scope ? subscribeCommittedAppShellPluginUiProjection : projection.subscribe;
    const pluginSelection = React.useSyncExternalStore(active ? subscribePluginSources : noSubscription,
        readPluginSources, readPluginSources);
    const pluginSources = React.useMemo(() => JSON.parse(pluginSelection) as RegistrySourceDescriptorV1[], [pluginSelection]);
    const homeCommunitySource = useHomeCommunitySource(scope, enabled);
    const select = React.useCallback((snapshot: PromptLibraryCatalogValueSnapshot<'registry-sources'>) => registrySourceRevision(
        listAppRegistrySources({ record: snapshot.value ?? { v: 2, sources: [], disabledSourceIds: [] }, pluginSources, homeCommunitySource }), [sourceId]),
    [pluginSources, homeCommunitySource, sourceId]);
    const selection = usePromptLibraryCatalogSelection('registry-sources', select, scope, { enabled: active, rowOnly: true });
    return React.useMemo(() => (JSON.parse(selection) as RegistrySourceDescriptorV1[])[0], [selection]);
}

function useRegistrySourceSelection(enabled: boolean, sourceIds?: readonly string[], kind?: RegistryKindV1, scope?: ServerAccountScope,
    { exactItem = false }: { exactItem?: boolean } = {}) {
    const presented = useLayoutPresentationActive();
    const active = enabled && presented;
    // A Machine still owing its registry sources may carry the only source of this kind (Deploy an app's starters),
    // so an empty selection waits for it; one that answered them, or failed, no longer may. A known catalog never waits.
    const activePluginsResolving = useAppShellPluginUiProjection(value => value.registrySourcesPending === true, active && scope === undefined);
    const readScopedPluginsPending = React.useCallback(() => scope ? readCurrentAppShellRegistrySourcesPending({ scope, declarationsOnly: true }) : false,
        [scope?.serverId, scope?.accountId]);
    const scopedPluginsResolving = React.useSyncExternalStore(scope && active ? subscribeCommittedAppShellPluginUiProjection : noSubscription,
        readScopedPluginsPending, readScopedPluginsPending);
    const pluginsResolving = scope === undefined ? activePluginsResolving : scopedPluginsResolving;
    const activeSources = useAppShellPluginUiProjection(value => scope === undefined ? value.pluginUiProjection?.registrySourcesById : undefined, active);
    const readSources = React.useCallback(() => scope ? readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true })?.registrySourcesById : undefined,
        [scope?.serverId, scope?.accountId]);
    const scopedSources = React.useSyncExternalStore(scope && active ? subscribeCommittedAppShellPluginUiProjection : noSubscription, readSources, readSources);
    const registrySourcesById = scope === undefined ? activeSources : scopedSources;
    const pluginSources = React.useMemo(() => projectPluginRegistrySources(registrySourcesById ? { registrySourcesById } : null), [registrySourcesById]);
    const homeCommunitySource = useHomeCommunitySource(scope, enabled);
    // The selection reconciles field by field through the structural-sharing owner, so an unchanged
    // notification or an equal sourceIds array returns the previous values without serialising them.
    const requestedIds = React.useRef<readonly string[] | undefined>(undefined);
    const selectedIds = requestedIds.current = retainDeep(requestedIds.current, sourceIds);
    const lifetime = React.useRef<{ fingerprint: string; revision: string; generation: number; sourceIds: readonly string[] | undefined } | null>(null);
    const priorIds = lifetime.current?.sourceIds;
    const held = React.useRef<RegistrySourceSelection | undefined>(undefined);
    const select = React.useCallback((snapshot: PromptLibraryCatalogValueSnapshot<'registry-sources'>) => {
        // Partial plugin membership cannot veto known catalogs; each admitted source reports its own failure.
        const { sources, matching, resolving } = selectRegistrySources({ record: snapshot.value,
            recordLoading: !exactItem && snapshot.value === null && snapshot.status === 'loading', pluginSources, pluginsResolving, homeCommunitySource, kind, selectedIds });
        const fingerprint = (ids: readonly string[] | undefined) => ids === undefined
            ? JSON.stringify([snapshot.revision, pluginSources, homeCommunitySource]) : registrySourceRevision(sources, ids);
        // The exact Action still consumes the requested source when it refuses a disabled descriptor.
        const consumedIds = exactItem || kind === undefined ? selectedIds : matching.map(source => source.id);
        const titles = kind === undefined ? [] : matching.map((source): [string, string] => [source.id, source.title]);
        return held.current = retainDeep(held.current, { fingerprint: fingerprint(consumedIds), priorFingerprint: fingerprint(priorIds),
            consumedIds: consumedIds ?? null, resolving, titles });
    }, [selectedIds, priorIds, pluginSources, homeCommunitySource, kind, pluginsResolving, exactItem]);
    const { fingerprint, priorFingerprint, consumedIds, resolving, titles } = usePromptLibraryCatalogSelection('registry-sources', select, scope, { enabled: active, rowOnly: true });
    const sourceTitles = React.useMemo(() => new Map(titles), [titles]);
    const previous = lifetime.current;
    // Changing the query's source selection acquires new rows while retaining the
    // former rows inert. Only a change to their consumed configuration retires them.
    const generation = previous ? previous.generation + Number(!resolving && previous.fingerprint !== priorFingerprint) : 0;
    const revision = previous && generation === previous.generation ? previous.revision : JSON.stringify([fingerprint, generation]);
    if (!resolving) lifetime.current = { fingerprint, revision, generation, sourceIds: consumedIds ?? undefined };
    // An unanswered source owner cannot retire a hydrated list or certify an empty one.
    const ids = resolving ? previous?.sourceIds : consumedIds ?? undefined;
    return React.useMemo(() => ({ revision, sourceIds: ids, resolving, sourceTitles }), [revision, ids, resolving, sourceTitles]);
}
