import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

/** One checkout's copy of a Workflow file: in this folder on this computer, on the branch that is checked out there. */
export type RepositoryWorkflowCheckout = Readonly<{
    workflow: string;
    /** `null` for a detached HEAD; absent when the file was read without one. */
    branch: string | null | undefined;
    machineId: string;
    workspaceId: string;
}>;

/** `null` where the folder isn't a known checkout: its Runs can't be told from those of another one. */
export function readRepositoryWorkflowCheckout(
    workflow: string | null | undefined,
    branch: string | null | undefined,
    project: Readonly<{ machineId?: string; workspaceRefId?: string }> | null | undefined,
): RepositoryWorkflowCheckout | null {
    if (!workflow || project?.machineId === undefined || project.workspaceRefId === undefined) return null;
    return { workflow, branch, machineId: project.machineId, workspaceId: project.workspaceRefId };
}

/** The Runs to look through; {@link isRepositoryWorkflowRun} says which of them are the file's own. */
export function repositoryWorkflowRunWindowId(checkout: RepositoryWorkflowCheckout): `machine-history:${string}` {
    return `machine-history:${checkout.machineId}`;
}

/** Whether a listed Run ran this file, on this branch, in this checkout. */
export function isRepositoryWorkflowRun(checkout: RepositoryWorkflowCheckout,
    run: Pick<WorkflowRunSummaryV1, 'sourceWorkflow' | 'where'> | null | undefined): boolean {
    const source = run?.sourceWorkflow;
    if (!source || source.workflow !== checkout.workflow) return false;
    if (source.branch !== undefined && source.branch !== checkout.branch) return false;
    const workspace = source.checkout?.workspace;
    // Earlier Runs recorded the checkout only in the accepted workspace target.
    if (workspace === undefined) return run?.where?.workspaceRefId === checkout.workspaceId && run.where.machineId === checkout.machineId;
    const machineId = workspace.kind === 'managed' ? workspace.controller.machineId : workspace.machineId;
    return workspace.workspaceId === checkout.workspaceId && machineId === checkout.machineId;
}
