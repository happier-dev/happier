import * as React from 'react';
import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import type { DeploymentTemplateRefV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { HostCatalogMark } from '@/components/ui/media/HappierBrandMark';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { admitRegistrySummaryMark, type RegistryCatalogItemSummary } from './registryBrandMark';
import { useRegistryItems } from './useRegistryItems';

function isInstalledApp(summary: RegistryItemSummaryV1, pin: DeploymentTemplateRefV1): boolean {
    return summary.kind === 'app' && summary.sourceId === pin.sourceId && summary.itemId === pin.itemId;
}

/** Artwork follows the publisher's current listing for this App across installed versions. */
export function registryAppIdentity(items: readonly RegistryCatalogItemSummary[], pin: DeploymentTemplateRefV1): Readonly<{ title: string; mark: HostCatalogMark }> | null {
    const item = items.find(summary => isInstalledApp(summary, pin));
    if (!item) return null;
    const mark = item.brandMark ?? admitRegistrySummaryMark(item).brandMark;
    return mark ? { title: item.title, mark } : null;
}

export function useRegistryAppIdentity(pin: DeploymentTemplateRefV1, scope: ServerAccountScope) {
    const sourceIds = React.useMemo(() => [pin.sourceId], [pin.sourceId]);
    const { items, stale } = useRegistryItems({ kind: 'app', sourceIds }, true, scope);
    return React.useMemo(() => stale ? null : registryAppIdentity(items, pin), [items, pin, stale]);
}
