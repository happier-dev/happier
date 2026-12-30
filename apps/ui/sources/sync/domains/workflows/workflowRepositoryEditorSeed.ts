import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowEditorDraftSeed, storeWorkflowEditorDraftSeed } from './workflowEditorDraftSeed';
import type { WorkflowSuiteTestReference } from './workflowSuiteDraft';
import type { WorkflowDebugOccurrence } from './workflowDebugRunSeed';

export type RepositoryEditorSeed = Readonly<{
    project: WorkflowProjectTargetV1;
    /** The file. Empty while `newSuite` has none yet. */
    workflow: string;
    /** A suite whose first Save writes its file, opened with these tests in it. */
    newSuite?: Readonly<{ tests: readonly WorkflowSuiteTestReference[] }>;
    debugRun?: Readonly<{ runId: string; stepLabel?: string }> & WorkflowDebugOccurrence;
}>;
const REPOSITORY_EDITOR_SEED = 'workflow-repository-editor';
const REPOSITORY_EDITOR_CONTEXT = 'workflow-repository-editor-context';
type RepositoryEditorContext = Pick<RepositoryEditorSeed, 'newSuite' | 'debugRun'> & Readonly<{
    sessionPlacement?: WorkflowProjectTargetV1['sessionPlacement'];
}>;

/** Internal navigation. An unregistered checkout uses the same machine and root fields as captured file links. */
export function createRepositoryWorkflowEditorRoute({ project, workflow, newSuite, debugRun }: RepositoryEditorSeed, lifetime: ServerAccountScopeLifetime) {
    const params: Record<string, string> = { serverId: lifetime.scope.serverId };
    if (project.workspaceRefId) {
        params.projectSourceId = project.workspaceRefId;
    } else {
        params.machineId = project.machineId;
        params.rootPath = project.directory;
    }
    if (workflow) params.workflow = workflow;
    else params.purpose = 'suite';
    if (newSuite || debugRun) {
        params.repositoryEditorContextId = storeWorkflowEditorDraftSeed(REPOSITORY_EDITOR_CONTEXT, {
            newSuite, debugRun,
            sessionPlacement: project.sessionPlacement,
        } satisfies RepositoryEditorContext, lifetime);
    }
    return { pathname: '/workflows/new' as const, params };
}

export function readRepositoryWorkflowEditorContext(id: string, scope?: ServerAccountScope | null) {
    return readWorkflowEditorDraftSeed<RepositoryEditorContext>(REPOSITORY_EDITOR_CONTEXT, id, scope);
}

export function storeRepositoryWorkflowTargetSeed(seed: RepositoryEditorSeed, lifetime: ServerAccountScopeLifetime) {
    return storeWorkflowEditorDraftSeed(REPOSITORY_EDITOR_SEED, seed, lifetime);
}

export function readRepositoryWorkflowEditorSeed(id: string, scope?: ServerAccountScope | null) {
    return readWorkflowEditorDraftSeed<RepositoryEditorSeed>(REPOSITORY_EDITOR_SEED, id, scope);
}
