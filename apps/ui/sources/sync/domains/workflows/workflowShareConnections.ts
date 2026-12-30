import type { ProviderConnectionsCatalogSnapshotV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { readAuthoredSessionModelSelection } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

import { readAuthoredWorkflowSteps } from './workflowAuthoredSteps';

export function readPrivateWorkflowShareConnections(
    definition: Parameters<typeof readAuthoredWorkflowSteps>[0] | null,
    catalog: ProviderConnectionsCatalogSnapshotV1 | undefined,
): ReadonlyArray<Readonly<{ step: string; connection: string }>> {
    if (!definition || catalog?.status !== 'ready') return [];
    return readAuthoredWorkflowSteps(definition).flatMap(({ name, selection }) => {
        const model = readAuthoredSessionModelSelection(selection);
        const id = model && readSessionModelSelectionProviderConnectionId(model);
        const connection = id ? catalog.catalog.connections.find(row => row.id === id) : undefined;
        return connection ? [{ step: name, connection: connection.displayName }] : [];
    });
}
