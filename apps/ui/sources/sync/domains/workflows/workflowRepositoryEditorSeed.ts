import type { WorkflowDocumentV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowEditorDraftSeed, storeWorkflowEditorDraftSeed } from './workflowEditorDraftSeed';
import type { WorkflowSuiteTestReference } from './workflowSuiteDraft';
import type { ReviewTestEditorTrial } from './workflowDefinitionDraftSeed';
import type { WorkflowDebugOccurrence } from './workflowDebugRunSeed';

export type RepositoryEditorSeed = Readonly<{
    project: WorkflowProjectTargetV1;
    /** The file. Empty while `newSuite` or `newTest` has none yet. */
    workflow: string;
    /** A suite whose first Save writes its file, opened with these tests in it. */
    newSuite?: Readonly<{ tests: readonly WorkflowSuiteTestReference[] }>;
    /** A test that isn't saved yet: its first Save writes the file that was chosen for it. */
    newTest?: Readonly<{ document: WorkflowDocumentV1; path: string; reviewTestTrial?: ReviewTestEditorTrial }>;
    /** `callingStepLabel` names this file's step that called the child Workflow the occurrence ran in. */
    debugRun?: Readonly<{ runId: string; stepLabel?: string; callingStepLabel?: string }> & WorkflowDebugOccurrence;
}>;
const REPOSITORY_EDITOR_SEED = 'workflow-repository-editor';
const REPOSITORY_EDITOR_CONTEXT = 'workflow-repository-editor-context';
type RepositoryEditorContext = Pick<RepositoryEditorSeed, 'newSuite' | 'newTest' | 'debugRun'> & Readonly<{
    sessionPlacement?: WorkflowProjectTargetV1['sessionPlacement'];
}>;

/**
 * Internal navigation. An unregistered checkout uses the same machine and root fields as captured file links. A Run
 * outlives its Project, so an address from a Run also names the folder the Run used.
 */
export function createRepositoryWorkflowEditorRoute({ project, workflow, newSuite, newTest, debugRun }: RepositoryEditorSeed,
    lifetime: ServerAccountScopeLifetime, fromRun = debugRun !== undefined) {
    const params: Record<string, string> = { serverId: lifetime.scope.serverId };
    if (project.workspaceRefId) params.projectSourceId = project.workspaceRefId;
    if (!project.workspaceRefId || fromRun) {
        params.machineId = project.machineId;
        params.rootPath = project.directory;
    }
    if (workflow) params.workflow = workflow;
    else params.purpose = newTest ? 'test' : 'suite';
    if (newSuite || newTest || debugRun) {
        params.repositoryEditorContextId = storeWorkflowEditorDraftSeed(REPOSITORY_EDITOR_CONTEXT, {
            newSuite, newTest, debugRun,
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
