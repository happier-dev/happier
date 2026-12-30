import * as React from 'react';
import { BOT_TEMPLATES_BUNDLE_ID, bundledCrewContributions } from '@happier-dev/plugins-bot-templates/catalog';
import type { PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import type { RegistryItemPointerV1 } from '@happier-dev/protocol/registries';
import type { CrewStoreCopyV1 } from '@happier-dev/protocol/sessions/crews/crewArtifactV1';

import { readPublishedDaemonProjectionFamily } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useAgentsAdministrationTargetSelection } from '@/components/settings/agents/collection/useAgentAdministrationCatalog';
import { useRegistryItems } from '@/registries/useRegistryItems';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { usePreferredLanguage } from '@/text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';

import { indexCrewStoreCopies, matchCrewStoreCopy } from './crewStoreCopy';
import type { CrewSummary } from './crewEditorActions';

type CrewCopy = Readonly<{ id: string; copy: PortableCrewV1 }>;
type PluginCrew = CrewCopy & Readonly<{ pluginId: string; pluginName?: string }>;
const bundledStarters = Object.entries(bundledCrewContributions);

export function useBundledCrewStarters() {
    const locale = usePreferredLanguage();
    return React.useMemo(() => bundledStarters.map(([id, { copy }]) => {
        const localize = (field: 'name' | 'description', fallback: string) => resolvePluginLocalizedText({
            projection: null, pluginId: BOT_TEMPLATES_BUNDLE_ID, locale,
            value: { key: `bundledPlugins.botTemplates.crews.${id}.${field}`, fallback },
        });
        const title = localize('name', copy.crew.name);
        const description = copy.crew.description ? localize('description', copy.crew.description) : null;
        return {
            id: `${BOT_TEMPLATES_BUNDLE_ID}/${id}`,
            copy: { ...copy, crew: { ...copy.crew, name: title, ...(description === null ? {} : { description }) } },
            title,
            description,
        };
    }), [locale]);
}
const NO_PLUGIN_CREWS: readonly PluginCrew[] = [];
const CREW_SECTIONS = ['familiesById.crews'] as const;

/** The Machine the reader manages Agents on, when it belongs to this Home: its plugins' crews and software are offered. */
export function useCrewCatalogMachineId(serverId: string): string | undefined {
    const { selectedTarget } = useAgentsAdministrationTargetSelection();
    return selectedTarget && selectedTarget.serverIdentityId === resolvePortableServerIdentityForRoutingId(serverId)
        ? selectedTarget.machineId : undefined;
}

function newerCrewStoreVersion(
    source: RegistryItemPointerV1, latestVersion: string | undefined,
): RegistryItemPointerV1 | null {
    return latestVersion && latestVersion !== source.version ? { ...source, version: latestVersion } : null;
}

/** The saved copy stays pinned. Open an offered version through the same Store draft operation. */
export function useCrewStoreUpdate(copy: CrewStoreCopyV1 | undefined, scope: ServerAccountScope | null): RegistryItemPointerV1 | null {
    const source = copy?.lineage.source;
    const read = useRegistryItem({ kind: 'crew', sourceId: source?.sourceId ?? '', itemId: source?.itemId ?? '' },
        !!source && !!scope, { scope: scope ?? undefined });
    return source && !read.stale && !read.error && read.item ? newerCrewStoreVersion(source, read.item.summary.version) : null;
}

export function useCrewBrowse(input: Readonly<{
    scope: ServerAccountScope;
    machineId?: string;
    enabled: boolean;
    query?: string;
    sourceIds?: readonly string[];
    saved: readonly CrewSummary[];
}>) {
    const { scope, machineId, enabled, query, sourceIds, saved } = input;
    const starters = useBundledCrewStarters();
    const store = useRegistryItems({ kind: 'crew', query, sourceIds }, enabled, scope);
    const pluginProjection = useDaemonMergedProjectionInputs({
        machineId, serverId: scope.serverId, enabled, sections: CREW_SECTIONS,
    });
    const inputs = pluginProjection.phase === 'ready' ? pluginProjection.inputs : null;
    const family = inputs && readPublishedDaemonProjectionFamily(inputs, 'crews');
    const packages = inputs?.pluginProjectionById;
    const plugins = React.useMemo(() => family ? Object.values(family.entriesById)
        .filter(entry => entry.pluginId !== BOT_TEMPLATES_BUNDLE_ID)
        .map(entry => ({ id: entry.id, copy: entry.definition.copy, pluginId: entry.pluginId,
            pluginName: resolveInstalledPluginText(entry.pluginId, 'displayName', packages?.[entry.pluginId]?.installedPackage?.displayName) })) : NO_PLUGIN_CREWS, [family, packages]);
    const listings = React.useMemo(() => {
        const copiesByItem = indexCrewStoreCopies(saved);
        return store.items.flatMap(item => {
            if (item.kind !== 'crew' || !item.version) return [];
            const pointer: RegistryItemPointerV1 = { sourceId: item.sourceId, itemId: item.itemId, version: item.version };
            const { copy, updateAvailable } = matchCrewStoreCopy(copiesByItem, pointer);
            return [{ item, pointer, copiedCrewId: copy?.crewId, updateAvailable }];
        });
    }, [saved, store.items]);
    return { starters, plugins, pluginPhase: pluginProjection.phase,
        pluginFailureReason: pluginProjection.failureReason, listings, store };
}
