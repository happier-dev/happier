import * as React from 'react';
import type { ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { projectAccountProviderCatalogCountsV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';
import type { DaemonProviderModelRowV1 } from '@happier-dev/protocol/rpc';

import { readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { useProviderCatalogForServer } from '@/sync/store/useProviderCatalog';

/** Counts follow Account rows; admitted declarations supply their portable model facts. */
export function useProviderCatalogCounts(serverId: string | null, declarationContext: ProviderDeclarationContext,
    options?: Readonly<{ enabled?: boolean }>) {
    const catalog = useProviderCatalogForServer(serverId, undefined, options);
    return React.useMemo(() => catalog?.data
        ? projectAccountProviderCatalogCountsV1({ catalog: catalog.data, definitions: readAccountProviderDeclarations(declarationContext) })
        : null, [catalog?.data, declarationContext]);
}

export function useProviderConnectionCatalogCount(input: Readonly<{
    serverId: string | null;
    declarationContext: ProviderDeclarationContext;
    connectionId: string;
    enabled: boolean;
    models: readonly DaemonProviderModelRowV1[];
    retainedModelCount?: number | null;
}>) {
    const { serverId, declarationContext, connectionId, enabled, models, retainedModelCount } = input;
    const accountCount = useProviderCatalogCounts(serverId, declarationContext, { enabled })?.[connectionId] ?? null;
    // The Account projection cannot count a Machine's discovered membership.
    return React.useMemo(() => {
        if (models.length > 0) return {
            shown: models.filter(model => model.visibility !== 'hidden_all_agents').length,
            total: models.length,
        };
        return retainedModelCount == null ? accountCount : { shown: retainedModelCount, total: retainedModelCount };
    }, [accountCount, models, retainedModelCount]);
}
