import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowEditorDraftSeed, storeWorkflowEditorDraftSeed } from './workflowEditorDraftSeed';
import type { WorkflowDebugOccurrence } from './workflowDebugRunSeed';

type RepositoryEditorSeed = Readonly<{
    project: WorkflowProjectTargetV1;
    workflow: string;
    debugRun?: Readonly<{ runId: string; stepLabel?: string }> & WorkflowDebugOccurrence;
}>;
const REPOSITORY_EDITOR_SEED = 'workflow-repository-editor';

export function createRepositoryWorkflowEditorRoute(seed: RepositoryEditorSeed, lifetime: ServerAccountScopeLifetime) {
    return { pathname: '/workflows/new' as const, params: { serverId: lifetime.scope.serverId,
        repositoryEditorSeedId: storeRepositoryWorkflowTargetSeed(seed, lifetime) } };
}

export function storeRepositoryWorkflowTargetSeed(seed: RepositoryEditorSeed, lifetime: ServerAccountScopeLifetime) {
    return storeWorkflowEditorDraftSeed(REPOSITORY_EDITOR_SEED, seed, lifetime);
}

export function readRepositoryWorkflowEditorSeed(id: string, scope?: ServerAccountScope | null) {
    return readWorkflowEditorDraftSeed<RepositoryEditorSeed>(REPOSITORY_EDITOR_SEED, id, scope);
}
