import * as React from 'react';
import { selectRegistryBotTemplateUpdatePointerV1, selectRegistryStoreBotTemplateReadDemandV1, selectRegistryStoreBotTemplateUpdateV1, REGISTRY_UPDATES_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/registries';
import { readBotTemplateArtifactV1, type BotTemplateInstance, type BotTemplateReleaseSourceV2 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { readBotTemplateUpdateOfferV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { useRegistryActionRead } from '@/registries/useRegistryActionRead';
import { useRegistryListSourceSelection, useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { useRegistryItem } from '@/registries/useRegistryItem';
import type { RegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import type { BotTemplateFollowOffer } from './useBotTemplateFollowOffer';

/** Registry selects the read; the existing template owner decides the nested release offer. */
export default function BotTemplatePluginFollowOffer(props: Readonly<{
    instance: BotTemplateInstance;
    /** The instance's own source, already known to be a followed one. */
    source: Extract<BotTemplateInstance['source'], { kind: 'plugin' | 'registry' }>;
    serverId: string;
    children: (offer: BotTemplateFollowOffer | null, failure?: Readonly<{ status: RegistryFailureStatus | null }>) => React.ReactNode;
}>) {
    const { instance, source: instanceSource, serverId } = props;
    const active = useActiveServerSnapshot();
    const enabled = instance.follow && areServerProfileIdentifiersEquivalent(active.serverId, serverId);
    const pointer = instanceSource.registryItem;
    const plugin = instanceSource.kind === 'plugin';
    const sourceIds = [pointer.sourceId];
    const selection = useRegistryListSourceSelection('botTemplate', enabled && !plugin, sourceIds);
    const descriptor = useRegistrySourceDescriptor(pointer.sourceId, enabled && !plugin);
    const demand = selectRegistryStoreBotTemplateReadDemandV1(descriptor);
    const legacy = !plugin && demand.kind === 'payload';
    const summary = useRegistryActionRead(REGISTRY_UPDATES_CHECK_ACTION_ID_V1,
        { kind: 'botTemplate', source: pointer }, value => value.results[0] ?? null,
        selection.revision, enabled && !plugin && !legacy, { sourceIds, resolving: selection.resolving,
            failures: value => value?.upstream.state === 'unchecked'
                ? [{ sourceId: pointer.sourceId, status: value.upstream.reason }] : [] });
    const storeUpdate = summary.value ? selectRegistryStoreBotTemplateUpdateV1(pointer, summary.value) : null;
    const bodySource = storeUpdate?.kind === 'read' ? storeUpdate.source : pointer;
    const { item, error, status, refresh } = useRegistryItem({ kind: plugin ? 'plugin' : 'botTemplate',
        sourceId: bodySource.sourceId, itemId: bodySource.itemId, ...(!plugin && !legacy ? { version: bodySource.version } : {}) },
        enabled && (plugin || (!selection.resolving && legacy) || storeUpdate?.kind === 'read'));
    const listing = plugin && item?.payload.kind === 'plugin' && 'listing' in item.payload ? item.payload.listing : null;
    const storeArtifact = !plugin && item?.payload.kind === 'botTemplate' ? readBotTemplateArtifactV1(item.payload) : null;
    const storeRelease = storeArtifact?.state === 'released' ? storeArtifact.release : null;
    const pluginId = listing?.pluginId;
    const installedVersion = useAppShellPluginUiProjection(value => enabled && pluginId
        ? value.pluginUiProjection?.installedPackagesById[pluginId]?.version : undefined);
    const observed = React.useRef<Readonly<{ pluginId: string; version: string | undefined }> | null>(null);
    React.useEffect(() => {
        if (!plugin || !enabled || !pluginId) { observed.current = null; return; }
        const previous = observed.current;
        observed.current = { pluginId, version: installedVersion };
        if (previous?.pluginId === pluginId && previous.version !== installedVersion) void refresh();
    }, [plugin, enabled, pluginId, installedVersion, refresh]);
    const selected = plugin ? listing ? selectRegistryBotTemplateUpdatePointerV1(pointer, listing) : null
        : legacy ? storeRelease && item?.summary.version ? { ...pointer, version: item.summary.version } : null
            : storeUpdate?.kind === 'current' ? pointer : storeRelease && storeUpdate?.kind === 'read' ? storeUpdate.source : null;
    const changed = enabled && selected !== null && selected.version !== pointer.version;
    const source = React.useMemo<BotTemplateReleaseSourceV2>(() => instanceSource.kind === 'plugin'
        ? { ...instanceSource, registryItem: selected ?? pointer }
        : { kind: 'registry', registryItem: selected ?? pointer },
        [instanceSource, pointer.sourceId, pointer.itemId, pointer.version, selected?.version]);
    const { preview } = useBotTemplateRecipient(source, serverId, plugin && changed);
    const offer: BotTemplateFollowOffer | null = !enabled || !selected ? null : !changed
        ? { offer: 'current', name: null, author: null, version: instance.acceptedVersion }
        : storeRelease ? { offer: readBotTemplateUpdateOfferV1(instance, storeRelease.version),
            name: storeRelease.content.identity.name, author: null, version: storeRelease.version }
        : preview ? { offer: readBotTemplateUpdateOfferV1(instance, preview.release.version),
            name: preview.release.content.identity.name, author: preview.presentation?.ownerDisplayName ?? null,
            version: preview.release.version } : null;
    const sourceStatus = !plugin && !legacy && storeUpdate?.kind === 'unavailable' ? storeUpdate.status ?? null : null;
    if (enabled && !plugin && !legacy && (sourceStatus || summary.status || summary.error)) return props.children(null, { status: sourceStatus ?? summary.status });
    if (enabled && (status || error)) return props.children(null, { status });
    return props.children(offer);
}
