import { useMemo } from 'react';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readProviderDeclarationPluginIds, type ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { useDisabledAccountPluginIds } from '@/sync/domains/plugins/availability/projection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** Portable declarations remain useful offline. A settled Account withdrawal excludes the source across catalog readers. */
export function useAccountProviderDeclarationContext(scope: ServerAccountScope | null, active: boolean,
    projection?: PluginProjectionV2 | null): ProviderDeclarationContext {
    const pluginIds = useMemo(() => readProviderDeclarationPluginIds(projection), [projection]);
    const disabledPluginIds = useDisabledAccountPluginIds(scope, pluginIds, active);
    return useMemo<ProviderDeclarationContext>(() => ({
        kind: 'account', projection, disabledPluginIds: new Set(disabledPluginIds),
    }), [disabledPluginIds, projection]);
}
