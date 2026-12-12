import * as React from 'react';
import { selectRegistryBotTemplateUpdatePointerV1 } from '@happier-dev/protocol/registries';
import { readBotTemplateArtifactV1, type BotTemplateInstance, type BotTemplateReleaseSourceV2 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { readBotTemplateUpdateOfferV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { useRegistryItem } from '@/registries/useRegistryItem';
import type { RegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useBotTemplateRecipient } from './useBotTemplateRecipient';
import type { BotTemplateFollowOffer } from './useBotTemplateFollowOffer';

/** One mounted Registry item determines the current release for plugin and direct Store template sources. */
export default function BotTemplatePluginFollowOffer(props: Readonly<{
    instance: BotTemplateInstance & { source: Extract<BotTemplateInstance['source'], { kind: 'plugin' | 'registry' }> };
    serverId: string;
    children: (offer: BotTemplateFollowOffer | null, failure?: Readonly<{ status: RegistryFailureStatus | null }>) => React.ReactNode;
}>) {
    const { instance, serverId } = props;
    const active = useActiveServerSnapshot();
    const enabled = instance.follow && areServerProfileIdentifiersEquivalent(active.serverId, serverId);
    const pointer = instance.source.registryItem;
    const plugin = instance.source.kind === 'plugin';
    const { item, error, status, refresh } = useRegistryItem({ kind: plugin ? 'plugin' : 'botTemplate', sourceId: pointer.sourceId, itemId: pointer.itemId }, enabled);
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
        : storeRelease && typeof item?.summary.version === 'string'
            ? { ...pointer, version: item.summary.version } : null;
    const changed = enabled && selected !== null && selected.version !== pointer.version;
    const source = React.useMemo<BotTemplateReleaseSourceV2>(() => plugin
        ? { ...instance.source, registryItem: selected ?? pointer }
        : { kind: 'registry', registryItem: selected ?? pointer },
        [plugin, instance.source, pointer.sourceId, pointer.itemId, pointer.version, selected?.version]);
    const { preview } = useBotTemplateRecipient(source, serverId, plugin && changed);
    const offer: BotTemplateFollowOffer | null = !enabled || !selected ? null : !changed
        ? { offer: 'current', name: null, author: null, version: instance.acceptedVersion }
        : storeRelease ? { offer: readBotTemplateUpdateOfferV1(instance, storeRelease.version),
            name: storeRelease.content.identity.name, author: null, version: storeRelease.version }
        : preview ? { offer: readBotTemplateUpdateOfferV1(instance, preview.release.version),
            name: preview.release.content.identity.name, author: preview.presentation?.ownerDisplayName ?? null,
            version: preview.release.version } : null;
    if (enabled && (status || error)) return props.children(null, { status });
    return props.children(offer);
}
