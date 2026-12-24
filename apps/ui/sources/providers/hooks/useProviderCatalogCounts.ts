import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { projectAccountProviderCatalogCountsV1, projectAccountProviderConnectionCatalogCountV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import type { DaemonProviderModelRowV1 } from '@happier-dev/protocol/rpc';

import { readAccountProviderDeclaration, readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { readProviderCatalogConnection, type ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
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
    const needsAccountCount = models.length === 0 && retainedModelCount == null;
    const [selectedId, source, manualModels, visibility] = useProviderCatalogForServer(serverId,
        useShallow((snapshot: ProviderCatalogSnapshot | null) => {
            const connection = needsAccountCount ? readProviderCatalogConnection(snapshot?.scope, connectionId) : null;
            return [connection?.id, connection?.source,
                connection ? readOwnRecordValue(snapshot?.data?.manualModelsByConnectionId, connection.id) : undefined,
                connection ? snapshot?.data?.modelVisibilityByRef : undefined] as const;
        }), { enabled: enabled && needsAccountCount });
    // The Account projection cannot count a Machine's discovered membership.
    return React.useMemo(() => {
        if (models.length > 0) return {
            shown: models.filter(model => model.visibility !== 'hidden_all_agents').length,
            total: models.length,
        };
        if (retainedModelCount != null) return { shown: retainedModelCount, total: retainedModelCount };
        if (!selectedId || !source || !visibility) return null;
        const definition = source.kind === 'custom' ? source.template
            : readAccountProviderDeclaration(source.contributionKey, declarationContext)?.definition;
        if (!definition) return null;
        const count = projectAccountProviderConnectionCatalogCountV1({ connectionId: selectedId, source: definition, manualModels, visibility });
        // A Provider that is asked for its models has an unknown number until somebody asked, not none.
        return count.total === 0 && 'probes' in definition.catalog ? null : count;
    }, [declarationContext, manualModels, models, retainedModelCount, selectedId, source, visibility]);
}
