import { createWorkflowDefinitionActions as createSharedWorkflowDefinitionActions,
  type WorkflowDefinitionArtifactOperations } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import type { WorkflowPluginSourceReaderV1 } from '@happier-dev/protocol';

import { encodeAccountArtifactListCursor } from '@/api/artifacts/accountArtifactStore';
import type { createWorkflowMaterializationHostV1 } from './workflowMaterializationHost';

/** CLI crypto/transport adapts the shared atomic definition and admission owners. */
export function createWorkflowDefinitionActions(params: Readonly<{
  artifactStore: WorkflowDefinitionArtifactOperations;
  allocateDefinitionId?: Parameters<typeof createSharedWorkflowDefinitionActions>[0]['allocateDefinitionId'];
  referenceServerId?: string;
  saveWorkflowSchedule?: Parameters<typeof createSharedWorkflowDefinitionActions>[0]['saveWorkflowSchedule'];
  removeWorkflowTriggers?: Parameters<typeof createSharedWorkflowDefinitionActions>[0]['removeWorkflowTriggers'];
  resolveMaterializer?: ReturnType<typeof createWorkflowMaterializationHostV1>;
  readPluginWorkflows?: WorkflowPluginSourceReaderV1;
  readReadingActionDefinition?: Parameters<typeof createSharedWorkflowDefinitionActions>[0]['readReadingActionDefinition'];
  readWorkflowTriggerSummaries?: Parameters<typeof createSharedWorkflowDefinitionActions>[0]['readWorkflowTriggerSummaries'];
  readWorkflowTriggerEvents?: Parameters<typeof createSharedWorkflowDefinitionActions>[0]['readWorkflowTriggerEvents'];
}>) {
  return createSharedWorkflowDefinitionActions({
    artifactStore: params.artifactStore,
    allocateDefinitionId: params.allocateDefinitionId,
    referenceServerId: params.referenceServerId,
    encodeListCursor: encodeAccountArtifactListCursor,
    readPluginWorkflows: params.readPluginWorkflows ?? (async (workflow) => {
      const [{ readPluginWorkflowSources }, { readCurrentContributionRegistry }] = await Promise.all([
        import('@/plugins/projection/registry/workflows'),
        import('@/agent/catalog/snapshot'),
      ]);
      return readPluginWorkflowSources(readCurrentContributionRegistry(), workflow);
    }),
    ...(params.readReadingActionDefinition ? { readReadingActionDefinition: params.readReadingActionDefinition } : {}),
    ...(params.readWorkflowTriggerSummaries ? { readWorkflowTriggerSummaries: params.readWorkflowTriggerSummaries } : {}),
    ...(params.readWorkflowTriggerEvents ? { readWorkflowTriggerEvents: params.readWorkflowTriggerEvents } : {}),
    ...(params.saveWorkflowSchedule ? { saveWorkflowSchedule: params.saveWorkflowSchedule } : {}),
    ...(params.removeWorkflowTriggers ? { removeWorkflowTriggers: params.removeWorkflowTriggers } : {}),
    ...(params.resolveMaterializer ? { resolveMaterializer: params.resolveMaterializer } : {}),
  });
}
