import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { projectAccountProviderCatalogCountsV1, projectAccountProviderConnectionCatalogCountV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';
import { readOwnRecordValue } from '@happier-dev/protocol/providers/ownRecordValue';
import type { DaemonProviderModelRowV1 } from '@happier-dev/protocol/rpc';

import { readAccountProviderDeclaration, readAccountProviderDeclarations } from '@/providers/catalog/accountProviderDeclarations';
import { readProviderCatalogConnection, type ProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useProviderCatalogSelection } from '@/sync/store/useProviderCatalog';

/** Counts follow Account rows; admitted declarations supply their portable model facts. */
export function useProviderCatalogCounts(catalog: ProviderCatalogSnapshot['data'], declarationContext: ProviderDeclarationContext) {
    return React.useMemo(() => catalog
        ? projectAccountProviderCatalogCountsV1({ catalog, definitions: readAccountProviderDeclarations(declarationContext) })
        : null, [catalog, declarationContext]);
}

export function useProviderConnectionCatalogCount(input: Readonly<{
    scope: ServerAccountScope | null;
    declarationContext: ProviderDeclarationContext;
    connectionId: string;
    enabled: boolean;
    models: readonly DaemonProviderModelRowV1[];
    retainedModelCount?: number | null;
}>) {
    const { scope, declarationContext, connectionId, enabled, models, retainedModelCount } = input;
    const needsAccountCount = models.length === 0 && retainedModelCount == null;
    const [selectedId, source, manualModels, visibility] = useProviderCatalogSelection(
        useShallow((snapshot: ProviderCatalogSnapshot | null) => {
            const connection = needsAccountCount ? readProviderCatalogConnection(snapshot?.scope, connectionId) : null;
            return [connection?.id, connection?.source,
                connection ? readOwnRecordValue(snapshot?.data?.manualModelsByConnectionId, connection.id) : undefined,
                connection ? snapshot?.data?.modelVisibilityByRef : undefined] as const;
        }), scope, { enabled: enabled && needsAccountCount });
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
        return projectAccountProviderConnectionCatalogCountV1({ connectionId: selectedId, source: definition, manualModels, visibility });
    }, [declarationContext, manualModels, models, retainedModelCount, selectedId, source, visibility]);
}
