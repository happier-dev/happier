import { describe, expect, it } from 'vitest';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, type ProviderConnectionsCatalogSnapshotV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ProviderConnectionV1Schema } from '@happier-dev/protocol/providers/connections/v1';
import { ProviderConnectionIdSchema, type ProviderConnectionId } from '@happier-dev/protocol/providers/ids';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import type { WorkflowBlock, WorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { readPrivateWorkflowShareConnections } from './workflowShareConnections';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const model = { agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: 'reviewer' };
const connection = ProviderConnectionV1Schema.parse({
    v: 1, id: 'pc_studio', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
    role: 'named', displayName: 'Studio', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
});
const catalog: ProviderConnectionsCatalogSnapshotV1 = {
    status: 'ready', revision: 1, catalog: { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [connection] },
};
const privateModel = (providerConnectionId: ProviderConnectionId): SessionModelSelection => ({
    v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', providerConnectionId, ...model },
});
const step = (id: string, name: string, execution?: WorkflowStepSelectionV1): WorkflowBlock => ({
    kind: 'step', id, name, document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' }, execution,
});

describe('readPrivateWorkflowShareConnections', () => {
    it('reports inherited and branch-local private choices and ignores Team, unresolved, and input choices', () => {
        const definition = {
            defaults: { agentTarget, modelSelection: privateModel(connection.id) },
            blocks: [
                step('review', 'Review'),
                { kind: 'parallel', id: 'parallel', failurePolicy: 'collect_outcomes', branches: [
                    { id: 'one', blocks: [step('audit', 'Audit', { modelSelection: privateModel(connection.id) })] },
                    { id: 'two', blocks: [step('unknown', 'Unknown', { modelSelection: privateModel(ProviderConnectionIdSchema.parse('pc_unknown')) })] },
                ] },
                step('group', 'Team review', { modelSelection: {
                    v: 2, updatedAt: 1, ref: { source: 'team_resource', resourceId: 'studio-team-model',
                        teamId: 'team-a', expectedResourceRevision: 1, deliveryMode: 'brokered', ...model },
                } }),
                step('from-input', 'Runner chooses', { engine: { kind: 'input', name: 'engine' } }),
            ],
        } satisfies Parameters<typeof readPrivateWorkflowShareConnections>[0];
        expect(readPrivateWorkflowShareConnections(definition, catalog)).toEqual([
            { step: 'Review', connection: 'Studio' },
            { step: 'Audit', connection: 'Studio' },
        ]);
        expect(readPrivateWorkflowShareConnections(definition, undefined)).toEqual([]);
    });
});
